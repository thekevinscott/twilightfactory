// The commands a Bash call runs, read with the vendored bash parser (#2070, #2083). Quoted text and heredoc bodies that are only
// written stay content (#1256, #2011); a script handed to another shell, eval or a wrapper command is read too.
import { relative, resolve } from 'node:path';
import { forEachChild, parse } from '../vendor/unbash/parser.js';

const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish']);
// Commands that run the rest of their words: options that take a value, and positionals before the command.
const WRAPPERS = new Map([
  ['env', { valued: new Set(['-u', '--unset', '-C', '--chdir']), assigns: true }],
  ['command', {}],
  ['exec', { valued: new Set(['-a']) }],
  ['builtin', {}],
  ['nohup', {}],
  ['time', { valued: new Set(['-f', '-o']) }],
  ['nice', { valued: new Set(['-n']) }],
  ['setsid', {}],
  ['stdbuf', { valued: new Set(['-i', '-o', '-e']) }],
  ['sudo', { valued: new Set(['-u', '-g']) }],
  ['xargs', { valued: new Set(['-a', '-d', '-E', '-I', '-L', '-n', '-P', '-s']) }],
  ['timeout', { valued: new Set(['-s', '-k']), positionals: 1 }],
]);
const GIT_VALUED = new Set(['-C', '-c']);
const SHELL_VALUED = new Set(['-o', '-O', '+o', '+O']);
// git commit's short options whose value is the rest of the cluster or the next word, and long ones that take the next word.
const COMMIT_SHORT_VALUED = new Set(['m', 'F', 'C', 'c', 't', 'S', 'u']);
const COMMIT_LONG_VALUED = new Set([
  '--message',
  '--file',
  '--author',
  '--date',
  '--template',
  '--reuse-message',
  '--reedit-message',
  '--fixup',
  '--squash',
  '--trailer',
  '--cleanup',
  '--pathspec-from-file',
]);

const base = word => word.split('/').at(-1);
const wordOf = word => (word.type === 'Assignment' ? word.text : (word.value ?? word.text ?? ''));
const ASSIGNMENT = /^(?<name>\w+)=(?<value>[\s\S]*)$/;

// The index of the command a wrapper runs.
function wrapped(spec, words) {
  let skip = spec.positionals ?? 0;
  let i = 1;
  while (i < words.length) {
    if (spec.valued?.has(words[i])) {
      i += 2;
    } else if (words[i].startsWith('-') || (spec.assigns && ASSIGNMENT.test(words[i]))) {
      i += 1;
    } else if (skip > 0) {
      skip -= 1;
      i += 1;
    } else {
      break;
    }
  }
  return i;
}

// The command under any wrappers, and the variables `env` sets for it.
function unwrap(words) {
  let rest = words;
  const assigns = [];
  for (let spec = WRAPPERS.get(base(rest[0] ?? '')); spec; spec = WRAPPERS.get(base(rest[0] ?? ''))) {
    const at = wrapped(spec, rest);
    if (spec.assigns) {
      for (const word of rest.slice(1, at)) {
        const match = word.match(ASSIGNMENT);
        if (match) {
          assigns.push([match.groups.name, match.groups.value]);
        }
      }
    }
    rest = rest.slice(at);
  }
  return { words: rest, assigns };
}

// The script a shell runs: its -c argument, else what it reads on stdin. A script file is not read.
function shellScript(args, node, piped) {
  const scripted = args.some(arg => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(arg));
  const positional = args.find((arg, i) => !(arg.startsWith('-') || arg.startsWith('+') || SHELL_VALUED.has(args[i - 1])));
  if (scripted || positional !== undefined) {
    return scripted ? (positional ?? '') : '';
  }
  const input = node.suffix.find(item => item.type === 'HereDoc' || item.type === 'HereString');
  if (input) {
    return input.type === 'HereDoc' ? (input.body?.text ?? '') : wordOf(input.target);
  }
  return piped ? undefined : '';
}

// The script a command hands on to run: eval's words, a shell's script, or undefined for a shell fed a pipe.
function handsOn([name = '', ...args], node, piped) {
  if (base(name) === 'eval') {
    return args.join(' ');
  }
  return SHELLS.has(base(name)) ? shellScript(args, node, piped) : '';
}

function readCommand(node, piped, found) {
  const assigns = [...node.prefix, ...node.suffix].filter(item => item.type === 'Assignment').map(item => [item.name, item.value ? wordOf(item.value) : '']);
  if (!node.name) {
    found.commands.push({ words: [], assigns });
    return;
  }
  const unwrapped = unwrap([node.name, ...node.args].map(wordOf));
  found.commands.push({ words: unwrapped.words, assigns: [...assigns, ...unwrapped.assigns] });
  const inner = handsOn(unwrapped.words, node, piped);
  if (inner === undefined) {
    found.commands.push({ words: [], assigns: [], opaque: true });
  } else if (inner) {
    readScript(inner, found);
  }
}

function readScript(text, found) {
  const piped = new Set();
  const visit = node => {
    if (node.type === 'Pipeline') {
      for (const later of node.commands.slice(1)) {
        piped.add(later.type === 'Redirected' ? later.command : later);
      }
    } else if (node.type === 'HereDoc') {
      found.heredocs.push(node.body?.text ?? '');
    } else if (node.type === 'Command') {
      readCommand(node, piped.has(node), found);
    }
    forEachChild(node, visit);
  };
  visit(parse(text));
}

/**
 * Every command the script runs, nested shells, eval and command substitutions included, as its words under any wrapper and the
 * variables it sets. A shell fed a pipe runs text the guard can't see: it shows as `opaque`. `heredocs` holds every heredoc body.
 */
export function walk(script) {
  const found = { commands: [], heredocs: [] };
  readScript(script, found);
  return found;
}

/** A git call's `-C` directories, in order, its subcommand and the words after it. */
export function gitCall(words) {
  const [name = '', ...args] = words;
  if (base(name) !== 'git') {
    return;
  }
  const dirs = [];
  for (let i = 0; i < args.length; i += 1) {
    if (GIT_VALUED.has(args[i])) {
      if (args[i] === '-C' && args[i + 1] !== undefined) {
        dirs.push(args[i + 1]);
      }
      i += 1;
    } else if (!args[i].startsWith('-')) {
      return { dirs, sub: args[i], rest: args.slice(i + 1) };
    }
  }
}

function shortCluster(cluster, next, options) {
  for (let j = 1; j < cluster.length; j += 1) {
    const letter = cluster[j];
    if (COMMIT_SHORT_VALUED.has(letter)) {
      const value = cluster.slice(j + 1);
      const taken = value === '' && 'mFCct'.includes(letter);
      options.values.push([letter, taken ? next : value]);
      return taken ? 1 : 0;
    }
    options.noVerify ||= letter === 'n';
    options.all ||= letter === 'a';
  }
  return 0;
}

/** What a `git commit`'s words ask for: `--no-verify`, `--all`, and each option's value as [option, value]. */
export function commitOptions(rest) {
  const options = { noVerify: false, all: false, values: [] };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--') {
      break;
    }
    if (arg.startsWith('--')) {
      const [flag, ...value] = arg.split('=');
      options.noVerify ||= flag === '--no-verify';
      options.all ||= flag === '--all';
      if (value.length > 0) {
        options.values.push([flag, value.join('=')]);
      } else if (COMMIT_LONG_VALUED.has(flag)) {
        options.values.push([flag, rest[i + 1]]);
        i += 1;
      }
    } else if (arg.startsWith('-') && arg.length > 1) {
      i += shortCluster(arg, rest[i + 1], options);
    }
  }
  return options;
}

const isTestRun = ([name = '', ...args]) => {
  const command = base(name);
  if (command === 'vitest') {
    return true;
  }
  if (command === 'just') {
    return args[0] === 'test';
  }
  if (['pnpm', 'pnpx', 'npx'].includes(command)) {
    const [tool] = args[0] === 'exec' ? args.slice(1) : args;
    return tool === 'vitest' || tool === 'test';
  }
  return false;
};

const ghOrPush = words => base(words[0] ?? '') === 'gh' || gitCall(words)?.sub === 'push';

const lefthookOff = ([name, value]) => name === 'LEFTHOOK' && (value === '0' || value === 'false');

const skipsHookIn = ({ words, assigns }) => {
  if (assigns.some(lefthookOff)) {
    return true;
  }
  const git = gitCall(words);
  return git?.sub === 'commit' && commitOptions(git.rest).noVerify;
};

export const runsGhOrPush = script => walk(script).commands.some(({ words, opaque }) => opaque || ghOrPush(words));

export const runsTests = script => walk(script).commands.some(({ words }) => isTestRun(words));

/** A commit with `--no-verify` or `-n`, or LEFTHOOK set to 0 or false, skips the pre-commit hook (#1833). */
export const skipsHook = script => walk(script).commands.some(skipsHookIn);

const PNPM_DIR = new Set(['-C', '--dir']);
const PNPM_VALUED = new Set(['--filter', '-F', '--filter-prod']);
// A path the shell would expand is not the text the guard reads.
const literalPath = dir => typeof dir === 'string' && dir !== '' && dir !== '-' && !/[$`~*?[]/.test(dir);
const inside = (root, dir) => {
  const rel = relative(root, dir);
  return !(rel.startsWith('..') || resolve(root, rel) !== dir);
};
const leaves = (root, from, dirs) => dirs.some(next => !(literalPath(next) && inside(root, resolve(from, next))));

// A pnpm call's `--dir` directories, its subcommand and the words after it.
function pnpmCall(words) {
  const [name = '', ...args] = words;
  if (base(name) !== 'pnpm') {
    return;
  }
  const dirs = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg.startsWith('--dir=')) {
      dirs.push(arg.slice('--dir='.length));
    } else if (PNPM_DIR.has(arg) || PNPM_VALUED.has(arg)) {
      if (PNPM_DIR.has(arg)) {
        dirs.push(args[i + 1]);
      }
      i += 1;
    } else if (!arg.startsWith('-')) {
      return { dirs, sub: arg, rest: args.slice(i + 1) };
    }
  }
}

/**
 * The script only adds dependencies with `pnpm add`, and only inside `root`: each `cd` and `--dir` stays in it, and nothing is
 * added globally (#2704).
 */
export function addsDependencyIn(script, cwd) {
  const { commands } = walk(script);
  const root = resolve(cwd);
  let dir = root;
  let adds = false;
  for (const { words, assigns, opaque } of commands) {
    if (opaque || assigns.length > 0) {
      return false;
    }
    if (words[0] === 'cd' && words.length === 2 && literalPath(words[1])) {
      dir = resolve(dir, words[1]);
      if (!inside(root, dir)) {
        return false;
      }
      continue;
    }
    const call = pnpmCall(words);
    const global = words.some(word => word === '-g' || word.startsWith('--global'));
    if (call?.sub !== 'add' || global || leaves(root, dir, call.dirs)) {
      return false;
    }
    adds = true;
  }
  return adds;
}
