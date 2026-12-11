import path from 'node:path';
import { marked } from 'marked';
import type { DirSQL } from 'dirsql';
import { parse } from 'smol-toml';
import * as gh from 'twilight-gh';
import { database } from './dirsql.js';
import { commentHtml } from './review-comment.js';
import { githubRepo } from './github-repo.js';
import { signedIn } from './state.js';
import { git, REVIEW_FILES_DIR } from './review-git.js';
import { markedHashes, markReviewed } from './review-marks.js';
import { commitsOf, mergedBy, mergesOf } from './review-commits.js';
import { around, changedFiles, contents, covers, type DiffFile, numbered, withMarkdown } from './review-diff-files.js';

export { REVIEW_FILES_DIR } from './review-git.js';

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

// Unreviewed first, then most important.
export const listReviewFiles = async (cwd: string): Promise<ReviewFile[]> => {
  const db = database(cwd);
  const rows = await db.query(
    'SELECT hash, target, sha, file, line, level, comment, source, created, reviewed_by, reviewed_on FROM review_files ORDER BY reviewed_on IS NOT NULL, level, hash',
  );
  const images = await db.query('SELECT hash, name FROM review_images ORDER BY name');
  const pending = await markedHashes(cwd);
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
    html: commentHtml(row.comment as string),
    source: row.source as string | null,
    created: row.created as string | null,
    images: images.filter(image => image.hash === row.hash).map(image => image.name as string),
    reviewed: row.reviewed_on !== null,
    reviewedBy: row.reviewed_by as string | null,
    reviewedOn: row.reviewed_on as string | null,
    pending: row.reviewed_on === null && pending.has(row.hash as string),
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

// Undefined unless the review targets a pull request that main has merged and the store holds. The store, not GitHub,
// so opening a card makes no read (#3276).
export const reviewPullRequest = async (cwd: string, hash: string): Promise<ReviewPullRequest | undefined> => {
  const db = database(cwd);
  const [row] = await db.query('SELECT target, sha FROM review_files WHERE hash = ?', [hash]);
  if (row?.target !== 'pr' || typeof row.sha !== 'string' || row.sha === '') {
    return;
  }
  const number = (await mergedBy(cwd, row.sha))?.number;
  if (number === undefined) {
    return;
  }
  const [pullRequest] = await db.query('SELECT title, body, url FROM pull_requests WHERE number = ?', [number]);
  if (pullRequest === undefined) {
    return;
  }
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  return { number, url: text(pullRequest.url), title: text(pullRequest.title), html: marked.parse(text(pullRequest.body), { async: false }) };
};

// Only names dirsql has seen, so a mark never reaches outside `.tf/review/`.
export const markReviewFilesReviewed = async (cwd: string, hashes: string[], now = new Date()) => {
  const known = new Set((await database(cwd).query('SELECT hash FROM review_files')).map(row => row.hash as string));
  return markReviewed(
    cwd,
    hashes.filter(hash => known.has(hash)),
    now,
  );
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
  const { found } = await markReviewFilesReviewed(cwd, [hash], now);
  return { found, url };
};
