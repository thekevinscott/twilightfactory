// Whether every gh and git push in a command acts on the sample repo, judged by where each one acts: the remote a push
// writes to and the repo gh acts on, never by what else the line mentions (#2013). Anything it can't place is refused.
// No imports: the mod's guard loads it as well as tf-worker's. A directory is the -C chain git resolves itself.

const SAMPLE = /^(?:[\w+.-]+:\/\/(?:[^@/]+@)?github\.com\/|[\w.-]+@github\.com:|github\.com\/)?thekevinbot\/sample-repo(?:\.git)?\/?(?:[/?#].*)?$/i;
// gh takes a pull request's or issue's URL in place of -R.
const GITHUB_URL = /(?:[\w+.-]+:\/\/(?:[^@/\s]+@)?|[\w.-]+@)?github\.com[/:][^\s'"]*/gi;
const HEREDOC = /<<-?\s*(?<quote>["']?)(?<tag>\w+)\k<quote>[^\n]*\n(?<body>[\s\S]*?)\n\s*\k<tag>\s*(?:\n|$)/g;
const TOKEN = /'[^']*'?|"(?:[^"\\]|\\[\s\S])*"?|\\[\s\S]|\$\(|[<>]\(|`|[;&|\n()]|[^\S\n]+|(?<![^\s;&|()])#[^\n]*|[^\s'"\\;&|()`#$<>]+|[\s\S]/g;
const SUBSTITUTION = /^(?:\$\(|[<>]\(|`)$/;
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

const doubleQuoted = token => token.slice(1, token.endsWith('"') && token.length > 1 ? -1 : undefined).replace(/\\(?<c>[$`"\\\n])/g, '$<c>');

// The text a token adds to its word, or undefined when it could run a command the words don't show.
function text(token) {
  if (SUBSTITUTION.test(token)) {
    return;
  }
  if (token.startsWith("'")) {
    return token.slice(1, token.endsWith("'") && token.length > 1 ? -1 : undefined);
  }
  if (token.startsWith('"')) {
    return /\$\(|`/.test(token.replace(/\\[\s\S]/g, '')) ? undefined : doubleQuoted(token);
  }
  return token.startsWith('\\') ? token.slice(1).replace('\n', '') : token;
}

function step(state, token) {
  if (/^[;&|\n()]$/.test(token)) {
    state.segments.push([]);
    state.word = undefined;
  } else if (/^\s+$/.test(token) || (token.startsWith('#') && state.word === undefined)) {
    state.word = undefined;
  } else {
    const added = text(token);
    state.unsafe ||= added === undefined;
    const words = state.segments.at(-1);
    if (state.word === undefined) {
      words.push('');
    }
    state.word = `${words.pop()}${added ?? ''}`;
    words.push(state.word);
  }
}

// The words of each simple command in the line, or undefined when a substitution hides what runs.
function commands(command) {
  const state = { segments: [[]], word: undefined, unsafe: false };
  const line = command.replace(HEREDOC, (match, quote, _tag, body) => {
    state.unsafe ||= !quote && /\$\(|`/.test(body);
    return `${match.slice(0, match.indexOf('\n'))}\n`;
  });
  for (const [token] of line.matchAll(TOKEN)) {
    step(state, token);
  }
  return state.unsafe ? undefined : state.segments.filter(words => words.length > 0);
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
