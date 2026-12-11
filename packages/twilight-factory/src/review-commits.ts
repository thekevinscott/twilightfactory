import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

const MAX_BUFFER = 256 * 1024 * 1024;

const git = async (cwd: string, args: string[]) => (await run('git', args, { cwd, encoding: 'utf8', maxBuffer: MAX_BUFFER })).stdout.trim();

const SHA = /^[0-9a-f]{4,40}$/i;

// git's `%s`: the message's first paragraph on one line.
const subjectOf = (body: string) => {
  const headers = body.indexOf('\n\n');
  const message = headers === -1 ? '' : body.slice(headers + 2);
  return (message.trimStart().split(/\n\s*\n/)[0] ?? '')
    .split('\n')
    .map(line => line.trim())
    .join(' ')
    .trim();
};

// One `cat-file` for every flag's commit, so hundreds of flags cost one process, not one each (#2246). Keyed by the sha
// as written, to the full sha and its subject.
export const commitsOf = async (cwd: string, shas: string[]) => {
  const known = new Map<string, { sha: string; subject: string }>();
  const asked = [...new Set(shas.filter(sha => SHA.test(sha)))];
  if (asked.length === 0) {
    return known;
  }
  const reading = run('git', ['cat-file', '--batch'], { cwd, encoding: 'buffer', maxBuffer: MAX_BUFFER });
  reading.child.stdin?.end(asked.map(sha => `${sha}^{commit}\n`).join(''));
  const out = await reading.then(
    ({ stdout }) => stdout,
    () => Buffer.alloc(0),
  );
  let at = 0;
  for (const sha of asked) {
    const eol = out.indexOf(10, at);
    if (eol === -1) {
      break;
    }
    const [oid = '', type = '', size = ''] = out.subarray(at, eol).toString('utf8').split(' ');
    at = eol + 1;
    if (type === 'commit') {
      known.set(sha, { sha: oid, subject: subjectOf(out.subarray(at, at + Number(size)).toString('utf8')) });
      at += Number(size) + 1;
    }
  }
  return known;
};

// HEAD's history as numbered commits, each with the commits whose parent it is.
const history = async (cwd: string) => {
  const lines = (await git(cwd, ['rev-list', '--parents', 'HEAD']).catch(() => ''))
    .split('\n')
    .filter(Boolean)
    .map(line => line.split(' '));
  const index = new Map(lines.map(([sha = ''], at) => [sha, at]));
  const children: number[][] = lines.map(() => []);
  for (const [child, [, ...parents]] of lines.entries()) {
    for (const parent of parents) {
      children[index.get(parent) ?? -1]?.push(child);
    }
  }
  return { index, children };
};

const MERGE_FORMAT = `${['%H', '%P', '%s', '%b'].join('%x1f')}%x1e`;

// GitHub's merge of a pull request, or tf's merge of one onto a train (#2585). The train's own pull request lands in a
// later GitHub merge, so the oldest match is the pull request the commit came from.
const MERGED = /^(?:Merge pull request|Train: pull request|Fix train: pull request) #(?<number>\d+)(?: |$)/;

export interface Merge {
  number: number;
  title: string;
  sha: string;
}

// Pull request merges into HEAD, oldest first, each with its first parent's number. A train's merge has no title.
const pullRequestMerges = async (cwd: string, index: Map<string, number>) =>
  (await git(cwd, ['log', '--merges', '--topo-order', `--format=${MERGE_FORMAT}`, 'HEAD']).catch(() => ''))
    .split('\x1e')
    .map(entry => entry.trim().split('\x1f'))
    .flatMap(([sha = '', parents = '', subject = '', body = '']) => {
      const number = MERGED.exec(subject)?.groups?.number;
      const title = subject.startsWith('Merge pull request') ? (body.trim().split('\n')[0] ?? '') : '';
      const at = index.get(sha);
      const first = index.get(parents.split(' ')[0] ?? '') ?? -1;
      return number === undefined || at === undefined ? [] : [{ at, first, merge: { number: Number(number), title, sha } }];
    })
    .reverse();

// Marks with `round` every commit that descends from `start`, not `start` itself.
const markDescendants = (children: number[][], seen: Int32Array, start: number, round: number) => {
  const queue = [...(children[start] ?? [])];
  while (queue.length > 0) {
    const next = queue.pop() ?? -1;
    if (seen[next] !== round) {
      seen[next] = round;
      queue.push(...(children[next] ?? []));
    }
  }
};

// GitHub's merge commit names the PR in its subject and carries its title as the body's first line, so this needs no
// GitHub read. A commit's PR is the oldest such merge on its way to HEAD whose first parent lacked it. HEAD's history is
// read once and walked in memory: a git call per flag took seconds with hundreds of flags (#2246). Keyed by full sha.
export const mergesOf = async (cwd: string, commits: string[]) => {
  const found = new Map<string, Merge>();
  if (commits.length === 0) {
    return found;
  }
  const { index, children } = await history(cwd);
  const merges = await pullRequestMerges(cwd, index);
  const seen = new Int32Array(children.length).fill(-1);
  for (const [round, commit] of [...new Set(commits)].entries()) {
    const start = index.get(commit);
    if (start === undefined) {
      continue;
    }
    markDescendants(children, seen, start, round);
    const merged = merges.find(({ at, first }) => seen[at] === round && first !== start && seen[first] !== round);
    if (merged) {
      found.set(commit, merged.merge);
    }
  }
  return found;
};

export const mergedBy = async (cwd: string, commit: string) => {
  const sha = (await commitsOf(cwd, [commit])).get(commit)?.sha;
  return sha === undefined ? null : ((await mergesOf(cwd, [sha])).get(sha) ?? null);
};
