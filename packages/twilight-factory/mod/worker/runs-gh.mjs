// Whether a command runs gh or git push, read with the vendored bash parser (#2070). Quoted text and heredoc bodies that
// are only written stay content (#1256, #2011); a script handed to another shell, eval or a wrapper command is read too.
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

const base = word => word.split('/').at(-1);
const wordOf = word => word.value ?? word.text ?? '';

// The index of the command a wrapper runs.
function wrapped(spec, words) {
  let skip = spec.positionals ?? 0;
  let i = 1;
  while (i < words.length) {
    if (spec.valued?.has(words[i])) {
      i += 2;
    } else if (words[i].startsWith('-') || (spec.assigns && /^\w+=/.test(words[i]))) {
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

function unwrap(words) {
  let rest = words;
  for (let spec = WRAPPERS.get(base(rest[0] ?? '')); spec; spec = WRAPPERS.get(base(rest[0] ?? ''))) {
    rest = rest.slice(wrapped(spec, rest));
  }
  return rest;
}

function gitPushes(args) {
  for (let i = 0; i < args.length; i += 1) {
    if (GIT_VALUED.has(args[i])) {
      i += 1;
    } else if (!args[i].startsWith('-')) {
      return args[i] === 'push';
    }
  }
  return false;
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

function runs(words, node, piped) {
  const [name = '', ...args] = unwrap(words);
  const command = base(name);
  if (command === 'gh') {
    return true;
  }
  if (command === 'git') {
    return gitPushes(args);
  }
  if (command === 'eval') {
    return runsGhOrPush(args.join(' '));
  }
  if (SHELLS.has(command)) {
    const script = shellScript(args, node, piped);
    // A shell fed a pipe runs text the guard can't see.
    return script === undefined || runsGhOrPush(script);
  }
  return false;
}

export function runsGhOrPush(command) {
  const piped = new Set();
  let found = false;
  const visit = node => {
    if (found) {
      return;
    }
    if (node.type === 'Pipeline') {
      for (const later of node.commands.slice(1)) {
        piped.add(later.type === 'Redirected' ? later.command : later);
      }
    }
    if (node.type === 'Command' && node.name) {
      found = runs([node.name, ...node.args].map(wordOf), node, piped.has(node));
    }
    forEachChild(node, visit);
  };
  visit(parse(command));
  return found;
}
