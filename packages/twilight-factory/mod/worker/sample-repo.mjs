// Whether every gh and git push in a command acts on the sample repo, judged by where each one acts: the remote a push
// writes to and the repo gh acts on, never by what else the line mentions (#2013). Anything it can't place is refused.
// unbash is vendored: the tf-worker guard runs this file with bare node from Claude Code's copy of the mod (#2024).
import { forEachChild, parse } from '../vendor/unbash/parser.js';

const SAMPLE = /^(?:[\w+.-]+:\/\/(?:[^@/]+@)?github\.com\/|[\w.-]+@github\.com:|github\.com\/)?thekevinbot\/sample-repo(?:\.git)?\/?(?:[/?#].*)?$/i;
// gh takes a pull request's or issue's URL in place of -R.
const GITHUB_URL = /(?:[\w+.-]+:\/\/(?:[^@/\s]+@)?|[\w.-]+@)?github\.com[/:][^\s'"]*/gi;
// Substitutions run commands the words don't show; the rest change a command's words after the guard reads them.
const RUNS = new Set(['CommandExpansion', 'ProcessSubstitution']);
const EXPANDS = new Set(['SimpleExpansion', 'ParameterExpansion', 'ArithmeticExpansion', 'BraceExpansion', 'Glob', 'ExtendedGlob']);
const API_VALUE = new Set([
  '-X',
  '--method',
  '-H',
  '--header',
  '-f',
  '-F',
  '--field',
  '--raw-field',
  '--input',
  '-q',
  '--jq',
  '-t',
  '--template',
  '--hostname',
  '--cache',
  '-p',
  '--preview',
]);
const PUSH_VALUE = new Set(['-o', '--push-option', '--repo']);
const REPO_VALUE = new Set(['-R', '--repo']);

const isSample = spec => SAMPLE.test(spec);

const hides = (node, types) => {
  let found = types.has(node.type);
  forEachChild(node, child => {
    found ||= hides(child, types);
  });
  return found;
};

const wordOf = arg => (arg.type === 'Assignment' ? arg.text : arg.value);

// The words of each simple command in the line, in order, or undefined when an expansion hides what runs.
function commands(command) {
  const script = parse(command);
  if (script.errors?.length || hides(script, RUNS)) {
    return;
  }
  const found = [];
  const visit = node => {
    if (node.type === 'Command') {
      found.push([...node.prefix.filter(arg => arg.type === 'Assignment'), ...(node.name ? [node.name] : []), ...node.args]);
    }
    forEachChild(node, visit);
  };
  visit(script);
  return found.some(args => args.some(arg => hides(arg, EXPANDS))) ? undefined : found.map(args => args.map(wordOf));
}

const at = (dir, args) => [...dir.flatMap(path => ['-C', path]), ...args];

async function remotesAreSample(git, dir) {
  const out = await git(at(dir, ['remote', '-v']));
  const urls = (out ?? '').split('\n').flatMap(line => line.split(/\s+/)[1] ?? []);
  return urls.length > 0 && urls.every(isSample);
}

function positionals(args, valued) {
  const found = [];
  for (let i = 0; i < args.length; i += 1) {
    if (valued.has(args[i])) {
      i += 1;
    } else if (!args[i].startsWith('-')) {
      found.push(args[i]);
    }
  }
  return found;
}

function flagValues(args, flags) {
  return args.flatMap((arg, i) => {
    const flag = arg.match(new RegExp(`^(?:${flags})(?:=(?<value>.*))?$`));
    return flag ? [flag.groups?.value ?? args[i + 1] ?? ''] : [];
  });
}

function ghEndpoint(git, dir, args) {
  const [endpoint = ''] = positionals(args.slice(args.indexOf('api') + 1), API_VALUE);
  if (/^\/?repos\/\{owner\}\/\{repo\}(?:[/?]|$)/.test(endpoint)) {
    return remotesAreSample(git, dir);
  }
  return /^\/?repos\/thekevinbot\/sample-repo(?:[/?]|$)/i.test(endpoint);
}

function ghOnSample(git, dir, args) {
  if (args.some(arg => (arg.match(GITHUB_URL) ?? []).some(url => !isSample(url)))) {
    return false;
  }
  const [sub, action, named] = positionals(args, REPO_VALUE);
  if (sub === 'api') {
    return ghEndpoint(git, dir, args);
  }
  const repos = flagValues(args, '-R|--repo');
  if (repos.length > 0) {
    return repos.every(isSample);
  }
  if (sub === 'repo' && action && named) {
    return isSample(named);
  }
  return remotesAreSample(git, dir);
}

async function pushOnSample(git, dir, args) {
  if (flagValues(args, '--receive-pack|--exec').length > 0) {
    return false;
  }
  const [remote = positionals(args, PUSH_VALUE)[0]] = flagValues(args, '--repo');
  if (remote === undefined) {
    return remotesAreSample(git, dir);
  }
  const urls = await git(at(dir, ['remote', 'get-url', '--push', '--all', remote]));
  return urls === undefined ? isSample(remote) : urls.trim().split('\n').every(isSample);
}

const sets = (prefix, env) => prefix.some(word => env.test(word));

// Only -C may come before push: -c, --git-dir and the like could point it at another remote.
function pushAct(words, i, dir) {
  const push = words.indexOf('push', i + 1);
  if (push < 0) {
    return [];
  }
  const chain = [...dir];
  let j = i + 1;
  while (j < push && words[j] === '-C') {
    chain.push(words[j + 1] ?? '');
    j += 2;
  }
  const clean = j === push && !sets(words.slice(0, i), /^GIT_\w*=/);
  return [git => clean && pushOnSample(git, chain, words.slice(push + 1))];
}

function acts(words, dir) {
  return words.flatMap((word, i) => {
    const name = word.split('/').at(-1);
    if (name === 'gh') {
      const clean = !sets(words.slice(0, i), /^(?:GH|GIT)_\w*=/);
      return [git => clean && ghOnSample(git, dir, words.slice(i + 1))];
    }
    return name === 'git' ? pushAct(words, i, dir) : [];
  });
}

// git(args) resolves to git's stdout, or undefined when it fails.
export async function onSampleRepo(command, cwd, git) {
  const segments = commands(command);
  if (!segments) {
    return false;
  }
  let dir = [cwd];
  const found = [];
  for (const words of segments) {
    if (['cd', 'pushd'].includes(words[0]) && words.length <= 2) {
      dir = [...dir, words[1] ?? '~'];
    } else {
      found.push(...acts(words, dir));
    }
  }
  const results = await Promise.all(found.map(act => act(git)));
  return results.length > 0 && results.every(Boolean);
}
