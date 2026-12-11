import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { parse, stringify, TomlDate } from 'smol-toml';
import * as gh from 'twilight-gh';
import { git, REVIEW_FILES_DIR } from './review-git.js';
import { signedIn } from './state.js';

// Every mark goes on this one branch, behind one pull request, until it merges (#2592).
const MARKS = 'review-marks';

const isAncestor = (cwd: string, ref: string, of: string) =>
  git(cwd, ['merge-base', '--is-ancestor', ref, of]).then(
    () => true,
    () => false,
  );

// The marks branch's head while its pull request has yet to merge into origin/main, which tf's pull brings in.
const openMarks = async (cwd: string) => {
  const head = await git(cwd, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${MARKS}^{commit}`]).catch(() => '');
  return head && !(await isAncestor(cwd, head, 'origin/main')) ? head : undefined;
};

// A push updates origin's tracking ref, so a marked file reads as pending until its PR merges and main is pulled.
export const markedHashes = async (cwd: string) => {
  if ((await openMarks(cwd)) === undefined) {
    return new Set<string>();
  }
  const names = await git(cwd, ['diff', '--name-only', `origin/main...origin/${MARKS}`, '--', REVIEW_FILES_DIR]).catch(() => '');
  return new Set(names.split('\n').flatMap(name => (name.endsWith('/comment.toml') ? [path.basename(path.dirname(name))] : [])));
};

const reviewer = async (cwd: string) => (await git(cwd, ['config', 'user.name']).catch(() => '')) || userInfo().username;

const day = (now: Date) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

// tf pulls main in the checkout, so the edits are committed with a scratch index onto the open marks branch, or onto
// origin/main when none is open, and pushed; no checkout is touched (#1460).
const pushReviewed = async (cwd: string, texts: Map<string, string>, parent: string, now: Date) => {
  const reviewed = stringify({ reviewed: { by: await reviewer(cwd), on: new TomlDate(day(now)) } });
  const scratch = await mkdtemp(path.join(tmpdir(), 'tf-review-'));
  const env = { ...process.env, GIT_INDEX_FILE: path.join(scratch, 'index'), GIT_TERMINAL_PROMPT: '0' };
  try {
    await git(cwd, ['read-tree', parent], { env });
    for (const [hash, text] of texts) {
      const blob = await git(cwd, ['hash-object', '-w', '--stdin'], { env, input: `${text}${text.endsWith('\n') ? '' : '\n'}\n${reviewed}\n` });
      await git(cwd, ['update-index', '--add', '--cacheinfo', `100644,${blob},${REVIEW_FILES_DIR}/${hash}/comment.toml`], { env });
    }
    const tree = await git(cwd, ['write-tree'], { env });
    const message = `Mark review ${[...texts.keys()].join(', ')} reviewed`;
    const commit = await git(cwd, ['commit-tree', tree, '-p', parent, '-m', message], { env });
    await git(cwd, ['push', 'origin', `${commit}:refs/heads/${MARKS}`], { env });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
};

// Each mark builds on the last one's push, so two at once would race for the branch.
let marking: Promise<unknown> = Promise.resolve();

const markNow = async (cwd: string, hashes: string[], now: Date): Promise<{ found: boolean; url?: string }> => {
  const already = await markedHashes(cwd);
  const texts = new Map<string, string>();
  let found = false;
  const unique = new Set(hashes);
  for (const hash of unique) {
    const text = await git(cwd, ['show', `origin/main:${REVIEW_FILES_DIR}/${hash}/comment.toml`]).catch(() => undefined);
    if (text === undefined) {
      continue;
    }
    found = true;
    if (!('reviewed' in parse(text) || already.has(hash))) {
      texts.set(hash, text);
    }
  }
  if (texts.size === 0) {
    return { found };
  }
  const open = await openMarks(cwd);
  await pushReviewed(cwd, texts, open ?? (await git(cwd, ['rev-parse', '--verify', 'origin/main^{commit}'])), now);
  if (open !== undefined) {
    return { found };
  }
  const { github, repo } = await signedIn(cwd);
  const { url, nodeId } = await gh.openPullRequest(github, repo, {
    head: MARKS,
    base: 'main',
    title: 'Mark review files reviewed',
    body: `Records the review files under ${REVIEW_FILES_DIR}/ marked reviewed on the review site. Later marks add to this pull request until it merges.`,
  });
  await gh.enableAutoMerge(github, { nodeId, draft: false });
  return { found, url };
};

// `hashes` are ones dirsql knows. `found` is false when origin/main has none of them to mark. `url` is the PR's, when
// this call opened one.
export const markReviewed = (cwd: string, hashes: string[], now = new Date()) => {
  const run = marking.then(() => markNow(cwd, hashes, now));
  marking = run.catch(() => undefined);
  return run;
};
