// Whether a Bash call only adds dependencies inside the agent's own worktree (#2704).
import { walk } from './runs-gh.mjs';

const PNPM_DIR = new Set(['-C', '--dir']);
const PNPM_VALUED = new Set(['--filter', '-F', '--filter-prod']);
// A path the shell would expand is not the text the guard reads.
const literalPath = dir => typeof dir === 'string' && dir !== '' && dir !== '-' && !/[$`~*?[]/.test(dir);
// The hooks module may import only its own files and claude-code, so no node:path here.
const resolve = (from, to) => {
  const parts = [];
  const path = `${to.startsWith('/') ? '' : from}/${to}`;
  for (const part of path.split('/')) {
    if (part === '..') {
      parts.pop();
    } else if (part !== '' && part !== '.') {
      parts.push(part);
    }
  }
  return `/${parts.join('/')}`;
};
const inside = (root, dir) => dir === root || dir.startsWith(root === '/' ? '/' : `${root}/`);
const leaves = (root, from, dirs) => dirs.some(next => !(literalPath(next) && inside(root, resolve(from, next))));

// A pnpm call's `--dir` directories, its subcommand and the words after it.
function pnpmCall(words) {
  const [name = '', ...args] = words;
  if (name.split('/').at(-1) !== 'pnpm') {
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
  const root = resolve('/', cwd);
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
