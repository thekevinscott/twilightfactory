import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { marked } from 'marked';
import type { DirSQL } from 'dirsql';
import { parse, stringify, TomlDate } from 'smol-toml';
import * as gh from 'twilight-gh';
import { database } from './dirsql.js';
import { githubRepo } from './github-repo.js';
import { signedIn } from './state.js';
import { commitsOf, mergedBy, mergesOf } from './review-commits.js';
import { around, changedFiles, contents, covers, type DiffFile, numbered, withMarkdown } from './review-diff-files.js';

// One flag per folder: `.tf/review/<hash>/comment.toml`, images beside it (#1445).
export const REVIEW_FILES_DIR = '.tf/review';

export interface ReviewFile {
  hash: string;
  target: string | null;
  commit: string | null;
  file: string | null;
  line: number | null;
  level: number;
  html: string;
  source: string | null;
  created: string | null;
  images: string[];
  reviewed: boolean;
  reviewedBy: string | null;
  reviewedOn: string | null;
  // Marked on a branch whose PR has not reached this checkout yet.
  pending: boolean;
  // `owner/name` on GitHub, so the site links there.
  repo: string | null;
  // The commit's subject line, when this checkout has the commit.
  subject: string | null;
  // The pull request whose merge brought the commit into this checkout's HEAD.
  pr: { number: number; title: string } | null;
}

const git = async (cwd: string, args: string[], options: { env?: NodeJS.ProcessEnv; input?: string } = {}) => {
  const run = promisify(execFile)('git', args, { cwd, encoding: 'utf8', env: options.env });
  if (options.input !== undefined) {
    run.child.stdin?.end(options.input);
  }
  return (await run).stdout.trim();
};

const branch = (hash: string) => `review-${hash}`;

// A push updates origin's tracking ref, so a marked file reads as pending until its PR merges and main is pulled.
const markedBranches = async (cwd: string) => {
  const refs = await git(cwd, ['for-each-ref', '--format=%(refname:lstrip=3)', 'refs/remotes/origin/review-*']).catch(() => '');
  return new Set(refs.split('\n').filter(Boolean));
};

// Unreviewed first, then most important.
export const listReviewFiles = async (cwd: string): Promise<ReviewFile[]> => {
  const db = database(cwd);
  const rows = await db.query(
    'SELECT hash, target, sha, file, line, level, comment, source, created, reviewed_by, reviewed_on FROM review_files ORDER BY reviewed_on IS NOT NULL, level, hash',
  );
  const images = await db.query('SELECT hash, name FROM review_images ORDER BY name');
  const pending = await markedBranches(cwd);
  const repo = await githubRepo(cwd).catch(() => null);
  const commits = await commitsOf(
    cwd,
    rows.map(row => (row.sha as string | null) ?? ''),
  );
  const merges = await mergesOf(
    cwd,
    rows.flatMap(row => {
      const sha = commits.get((row.sha as string | null) ?? '')?.sha;
      return row.target === 'pr' && sha !== undefined ? [sha] : [];
    }),
  );
  const described = rows.map(row => {
    const commit = commits.get((row.sha as string | null) ?? '');
    const merged = commit && row.target === 'pr' ? merges.get(commit.sha) : undefined;
    return { subject: commit?.subject || null, pr: merged ? { number: merged.number, title: merged.title } : null };
  });
  return rows.map((row, index) => ({
    hash: row.hash as string,
    target: row.target as string | null,
    commit: row.sha as string | null,
    file: row.file as string | null,
    line: row.line as number | null,
    level: row.level as number,
    html: marked.parse(row.comment as string, { async: false }),
    source: row.source as string | null,
    created: row.created as string | null,
    images: images.filter(image => image.hash === row.hash).map(image => image.name as string),
    reviewed: row.reviewed_on !== null,
    reviewedBy: row.reviewed_by as string | null,
    reviewedOn: row.reviewed_on as string | null,
    pending: row.reviewed_on === null && pending.has(branch(row.hash as string)),
    repo,
    subject: described[index]?.subject ?? null,
    pr: described[index]?.pr ?? null,
  }));
};

// A `file` flag gets the hunk at its line in that file, or the lines around it when the commit left them alone. A `pr`
// flag gets its pull request's merge against main's side of it; `merge` is null when none merged the commit, and the
// diff is the commit's own. A `commit` flag gets its commit.
export const reviewDiff = async (cwd: string, hash: string): Promise<{ files: DiffFile[]; merge: string | null }> => {
  const [row] = await database(cwd).query('SELECT target, sha, file, line FROM review_files WHERE hash = ?', [hash]);
  const commit = row?.sha as string | null | undefined;
  if (!commit) {
    return { files: [], merge: null };
  }
  const merge = row?.target === 'pr' ? ((await mergedBy(cwd, commit))?.sha ?? null) : null;
  const shown = merge ?? commit;
  const only = row?.target === 'file' ? ((row.file as string | null) ?? undefined) : undefined;
  const line = only === undefined ? null : (row?.line as number | null);
  const changed = await changedFiles(cwd, shown, only);
  if (changed === undefined) {
    return { files: [], merge };
  }
  if (only !== undefined && line !== null) {
    const lines = await contents(cwd, shown, only);
    if (lines.length === 0) {
      return { files: [], merge };
    }
    const hunks = changed[0]?.hunks ?? [];
    const at = hunks.filter(hunk => covers(hunk, line));
    return { files: [withMarkdown({ path: only, hunks: at.length > 0 ? at.map(numbered) : [around(lines, hunks, line)], lines })], merge };
  }
  const files = await Promise.all(
    changed.map(async file => withMarkdown({ path: file.path, hunks: file.hunks.map(numbered), lines: await contents(cwd, shown, file.path) })),
  );
  return { files, merge };
};

const REVIEW_TABLES = new Set(['review_files', 'review_images']);

interface Changes {
  count: number;
  wakers: Set<() => void>;
}

// One watch per checkout, never stopped: a stopped dirsql stream kept polling (#1227).
const watched = new Map<DirSQL, Changes>();

const changes = (db: DirSQL) => {
  const known = watched.get(db);
  if (known) {
    return known;
  }
  const fresh: Changes = { count: 0, wakers: new Set() };
  watched.set(db, fresh);
  void (async () => {
    for await (const { table } of db.watch()) {
      if (table === null || !REVIEW_TABLES.has(table)) {
        continue;
      }
      fresh.count += 1;
      for (const wake of fresh.wakers) {
        wake();
      }
      fresh.wakers.clear();
    }
  })().catch(() => {
    if (watched.get(db) === fresh) {
      watched.delete(db);
    }
  });
  return fresh;
};

// How many times the review files have changed, once that differs from `seen`, so a caller that missed one still
// hears of it (#1482).
export const reviewChanges = async (cwd: string, seen: number) => {
  const db = database(cwd);
  const state = changes(db);
  await db.ready;
  if (state.count !== seen) {
    return state.count;
  }
  await new Promise<void>(resolve => {
    state.wakers.add(resolve);
  });
  return state.count;
};

// Only names dirsql has seen, so a request never reaches outside `.tf/review/`.
export const reviewImagePath = async (cwd: string, hash: string, name: string) => {
  const rows = await database(cwd).query('SELECT 1 FROM review_images WHERE hash = ? AND name = ?', [hash, name]);
  return rows.length > 0 ? path.join(cwd, REVIEW_FILES_DIR, hash, name) : undefined;
};

export interface ReviewPullRequest {
  number: number;
  url: string;
  title: string;
  html: string;
}

// Undefined unless the review targets a pull request that main has merged.
export const reviewPullRequest = async (
  cwd: string,
  hash: string,
  { github, repo }: { github: ReturnType<typeof gh.client>; repo: string },
): Promise<ReviewPullRequest | undefined> => {
  const [row] = await database(cwd).query('SELECT target, sha FROM review_files WHERE hash = ?', [hash]);
  if (row?.target !== 'pr' || typeof row.sha !== 'string' || row.sha === '') {
    return;
  }
  const number = (await mergedBy(cwd, row.sha))?.number;
  if (number === undefined) {
    return;
  }
  const { url, title, body, bodyHtml } = await gh.pullRequestBody(github, repo, number);
  return { number, url, title, html: bodyHtml ?? marked.parse(body, { async: false }) };
};

const reviewer = async (cwd: string) => (await git(cwd, ['config', 'user.name']).catch(() => '')) || userInfo().username;

const day = (now: Date) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

// tf pulls main in the checkout, so the edit is committed onto origin/main with a scratch index and pushed to a
// branch of its own; no checkout is touched (#1460).
const pushReviewed = async (cwd: string, hash: string, text: string, now: Date) => {
  const file = `${REVIEW_FILES_DIR}/${hash}/comment.toml`;
  const reviewed = stringify({ reviewed: { by: await reviewer(cwd), on: new TomlDate(day(now)) } });
  const scratch = await mkdtemp(path.join(tmpdir(), 'tf-review-'));
  const env = { ...process.env, GIT_INDEX_FILE: path.join(scratch, 'index'), GIT_TERMINAL_PROMPT: '0' };
  try {
    const main = await git(cwd, ['rev-parse', '--verify', 'origin/main^{commit}']);
    await git(cwd, ['read-tree', main], { env });
    const blob = await git(cwd, ['hash-object', '-w', '--stdin'], { env, input: `${text}${text.endsWith('\n') ? '' : '\n'}\n${reviewed}\n` });
    await git(cwd, ['update-index', '--add', '--cacheinfo', `100644,${blob},${file}`], { env });
    const tree = await git(cwd, ['write-tree'], { env });
    const commit = await git(cwd, ['commit-tree', tree, '-p', main, '-m', `Mark review ${hash} reviewed`], { env });
    await git(cwd, ['push', 'origin', `${commit}:refs/heads/${branch(hash)}`], { env });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
};

// `found` is false when origin/main has no such review file to mark. `url` is the PR's, when this call opened one.
export const markReviewFileReviewed = async (cwd: string, hash: string, now = new Date()): Promise<{ found: boolean; url?: string }> => {
  const rows = await database(cwd).query('SELECT 1 FROM review_files WHERE hash = ?', [hash]);
  if (rows.length === 0) {
    return { found: false };
  }
  const text = await git(cwd, ['show', `origin/main:${REVIEW_FILES_DIR}/${hash}/comment.toml`]).catch(() => undefined);
  if (text === undefined) {
    return { found: false };
  }
  if ('reviewed' in parse(text) || (await markedBranches(cwd)).has(branch(hash))) {
    return { found: true };
  }
  await pushReviewed(cwd, hash, text, now);
  const { github, repo } = await signedIn(cwd);
  const { url, nodeId } = await gh.openPullRequest(github, repo, {
    head: branch(hash),
    base: 'main',
    title: `Mark review ${hash} reviewed`,
    body: `Records that ${REVIEW_FILES_DIR}/${hash}/comment.toml was reviewed, from the review site.`,
  });
  await gh.enableAutoMerge(github, { nodeId, draft: false });
  return { found: true, url };
};

const quote = (text: string) =>
  text
    .trimEnd()
    .split('\n')
    .map(line => (line ? `> ${line}` : '>'))
    .join('\n');

// Kevin's way to disagree with a flag from its card: an issue led by his text that quotes and links it, then the flag marked reviewed.
export const fileReviewIssue = async (cwd: string, hash: string, text: string, now = new Date()): Promise<{ found: boolean; url?: string }> => {
  const known = await database(cwd).query('SELECT 1 FROM review_files WHERE hash = ?', [hash]);
  const file = `${REVIEW_FILES_DIR}/${hash}/comment.toml`;
  const toml = known.length > 0 ? await git(cwd, ['show', `origin/main:${file}`]).catch(() => undefined) : undefined;
  if (toml === undefined) {
    return { found: false };
  }
  const flag = parse(toml);
  const comment = typeof flag.comment === 'string' ? flag.comment : '';
  const first = comment.trim().split('\n')[0] ?? '';
  const headline = first.length > 70 ? `${first.slice(0, 69)}…` : first;
  const by = typeof flag.source === 'string' ? `, by ${flag.source}` : '';
  const { github, repo } = await signedIn(cwd);
  const { url } = await gh.createIssue(github, repo, {
    title: `Review ${hash}: ${headline}`,
    body: [text.trim(), '', `From review flag \`${hash}\`: [${file}](https://github.com/${repo}/blob/main/${file})${by}.`, '', quote(comment)].join('\n'),
  });
  const { found } = await markReviewFileReviewed(cwd, hash, now);
  return { found, url };
};
