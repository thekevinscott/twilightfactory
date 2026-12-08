import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { parsePatch, type StructuredPatchHunk } from "diff";
import { marked } from "marked";
import type { DirSQL } from "dirsql";
import { parse, stringify, TomlDate } from "smol-toml";
import * as gh from "twilight-gh";
import { database } from "./dirsql.js";
import { githubRepo } from "./github-repo.js";
import { signedIn } from "./state.js";

// One flag per folder: `.tf/review/<hash>/comment.toml`, images beside it (#1445).
export const REVIEW_FILES_DIR = ".tf/review";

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
  const run = promisify(execFile)("git", args, { cwd, encoding: "utf8", env: options.env });
  if (options.input !== undefined) { run.child.stdin?.end(options.input); }
  return (await run).stdout.trim();
};

const branch = (hash: string) => `review-${hash}`;

// A push updates origin's tracking ref, so a marked file reads as pending until its PR merges and main is pulled.
const markedBranches = async (cwd: string) => {
  const refs = await git(cwd, ["for-each-ref", "--format=%(refname:lstrip=3)", "refs/remotes/origin/review-*"]).catch(() => "");
  return new Set(refs.split("\n").filter(Boolean));
};

const subjectOf = (cwd: string, sha: string) => git(cwd, ["log", "-1", "--format=%s", sha, "--"]).catch(() => null);

const MERGE_FORMAT = `${["%H", "%P", "%s", "%b"].join("%x1f")}%x1e`;

const MERGED = /^Merge pull request #(?<number>\d+) /;

const isAncestor = (cwd: string, sha: string, of: string) =>
  git(cwd, ["merge-base", "--is-ancestor", sha, of]).then(() => true, () => false);

// GitHub's merge commit names the PR in its subject and carries its title as the body's first line, so this needs no
// GitHub read. The PR is the oldest such merge whose first parent lacked the commit.
const mergedBy = async (cwd: string, commit: string) => {
  const log = await git(cwd, ["log", "--merges", "--ancestry-path", "--reverse", `--format=${MERGE_FORMAT}`, `${commit}..HEAD`]).catch(() => "");
  for (const entry of log.split("\x1e")) {
    const [sha = "", parents = "", subject = "", body = ""] = entry.trim().split("\x1f");
    const number = MERGED.exec(subject)?.groups?.number;
    const [first = ""] = parents.split(" ");
    if (number !== undefined && !(await isAncestor(cwd, commit, first))) {
      return { number: Number(number), title: body.trim().split("\n")[0] ?? "", sha };
    }
  }
  return null;
};

const commitTarget = async (cwd: string, target: string | null, sha: string | null) => {
  if (sha === null || !/^[0-9a-f]{4,40}$/i.test(sha)) { return { subject: null, pr: null }; }
  const [subject, merged] = await Promise.all([subjectOf(cwd, sha), target === "pr" ? mergedBy(cwd, sha) : null]);
  return { subject: subject || null, pr: merged && { number: merged.number, title: merged.title } };
};

// Unreviewed first, then most important.
export const listReviewFiles = async (cwd: string): Promise<ReviewFile[]> => {
  const db = database(cwd);
  const rows = await db.query(
    "SELECT hash, target, sha, file, line, level, comment, source, created, reviewed_by, reviewed_on FROM review_files ORDER BY reviewed_on IS NOT NULL, level, hash",
  );
  const images = await db.query("SELECT hash, name FROM review_images ORDER BY name");
  const pending = await markedBranches(cwd);
  const repo = await githubRepo(cwd).catch(() => null);
  const described = await Promise.all(rows.map(row => commitTarget(cwd, row.target as string | null, row.sha as string | null)));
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

export interface DiffLine { kind: "add" | "del" | "ctx"; old: number | null; new: number | null; text: string }
export interface DiffHunk { oldStart: number; newStart: number; lines: DiffLine[] }
// `lines` is the file at the commit, so the page can reveal the unchanged lines around a hunk.
export interface DiffFile { path: string; hunks: DiffHunk[]; lines: string[] }

const AROUND = 3;
const KINDS: Record<string, DiffLine["kind"]> = { "+": "add", "-": "del", " ": "ctx" };

// jsdiff already moves an empty side's start to the line after it, so each start is the first line's number.
const numbered = (hunk: StructuredPatchHunk): DiffHunk => {
  let old = hunk.oldStart;
  let now = hunk.newStart;
  const lines = hunk.lines.flatMap(text => {
    const kind = KINDS[text[0] ?? ""];
    if (kind === undefined) { return []; }
    const line = { kind, old: kind === "add" ? null : old, new: kind === "del" ? null : now, text: text.slice(1) };
    if (kind !== "add") { old += 1; }
    if (kind !== "del") { now += 1; }
    return [line];
  });
  return { oldStart: hunk.oldStart, newStart: hunk.newStart, lines };
};

const NO_FILE = "/dev/null";

// Untrimmed: a diff's last line or a file's first can be whitespace.
const raw = async (cwd: string, args: string[]) =>
  (await promisify(execFile)("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })).stdout;

const contents = async (cwd: string, commit: string, file: string) => {
  const text = await raw(cwd, ["show", `${commit}:${file}`]).catch(() => undefined);
  return text === undefined ? [] : text.replace(/\n$/, "").split("\n");
};

const covers = (hunk: StructuredPatchHunk, line: number) => hunk.newStart <= line && line < hunk.newStart + hunk.newLines;

// The unchanged lines around `line`, numbered on the old side past the hunks above it.
const around = (lines: string[], hunks: StructuredPatchHunk[], line: number): DiffHunk => {
  const shift = hunks.filter(hunk => hunk.newStart + hunk.newLines <= line).reduce((sum, hunk) => sum + hunk.newLines - hunk.oldLines, 0);
  const first = Math.max(1, line - AROUND);
  const last = Math.min(lines.length, line + AROUND);
  return {
    oldStart: first - shift,
    newStart: first,
    lines: Array.from({ length: last - first + 1 }, (_, i) => ({ kind: "ctx" as const, old: first + i - shift, new: first + i, text: lines[first + i - 1] ?? "" })),
  };
};

// A merge shows against its first parent, so it reads as the whole pull request.
const changedFiles = async (cwd: string, commit: string, only: string | undefined) => {
  const patch = await raw(cwd, [
    "show", "--format=", "--no-color", "--no-ext-diff", "--no-renames", "--no-prefix", "--diff-merges=first-parent", commit,
    ...(only === undefined ? [] : ["--", only]),
  ]).catch(() => undefined);
  return patch === undefined ? undefined : parsePatch(patch).flatMap(file => {
    const name = file.newFileName === NO_FILE ? file.oldFileName : file.newFileName;
    return name === undefined ? [] : [{ path: name, hunks: file.hunks }];
  });
};

// A `file` flag gets the hunk at its line in that file, or the lines around it when the commit left them alone. A `pr`
// flag gets its pull request's merge against main's side of it; `merge` is null when none merged the commit, and the
// diff is the commit's own. A `commit` flag gets its commit.
export const reviewDiff = async (cwd: string, hash: string): Promise<{ files: DiffFile[]; merge: string | null }> => {
  const [row] = await database(cwd).query("SELECT target, sha, file, line FROM review_files WHERE hash = ?", [hash]);
  const commit = row?.sha as string | null | undefined;
  if (!commit) { return { files: [], merge: null }; }
  const merge = row?.target === "pr" ? ((await mergedBy(cwd, commit))?.sha ?? null) : null;
  const shown = merge ?? commit;
  const only = row?.target === "file" ? ((row.file as string | null) ?? undefined) : undefined;
  const line = only === undefined ? null : (row?.line as number | null);
  const changed = await changedFiles(cwd, shown, only);
  if (changed === undefined) { return { files: [], merge }; }
  if (only !== undefined && line !== null) {
    const lines = await contents(cwd, shown, only);
    if (lines.length === 0) { return { files: [], merge }; }
    const hunks = changed[0]?.hunks ?? [];
    const at = hunks.filter(hunk => covers(hunk, line));
    return { files: [{ path: only, hunks: at.length > 0 ? at.map(numbered) : [around(lines, hunks, line)], lines }], merge };
  }
  const files = await Promise.all(changed.map(async file => ({ path: file.path, hunks: file.hunks.map(numbered), lines: await contents(cwd, shown, file.path) })));
  return { files, merge };
};

const REVIEW_TABLES = new Set(["review_files", "review_images"]);

interface Changes { count: number; wakers: Set<() => void> }

// One watch per checkout, never stopped: a stopped dirsql stream kept polling (#1227).
const watched = new Map<DirSQL, Changes>();

const changes = (db: DirSQL) => {
  const known = watched.get(db);
  if (known) { return known; }
  const fresh: Changes = { count: 0, wakers: new Set() };
  watched.set(db, fresh);
  void (async () => {
    for await (const { table } of db.watch()) {
      if (table === null || !REVIEW_TABLES.has(table)) { continue; }
      fresh.count += 1;
      for (const wake of fresh.wakers) { wake(); }
      fresh.wakers.clear();
    }
  })().catch(() => {
    if (watched.get(db) === fresh) { watched.delete(db); }
  });
  return fresh;
};

// How many times the review files have changed, once that differs from `seen`, so a caller that missed one still
// hears of it (#1482).
export const reviewChanges = async (cwd: string, seen: number) => {
  const db = database(cwd);
  const state = changes(db);
  await db.ready;
  if (state.count !== seen) { return state.count; }
  await new Promise<void>(resolve => { state.wakers.add(resolve); });
  return state.count;
};

// Only names dirsql has seen, so a request never reaches outside `.tf/review/`.
export const reviewImagePath = async (cwd: string, hash: string, name: string) => {
  const rows = await database(cwd).query("SELECT 1 FROM review_images WHERE hash = ? AND name = ?", [hash, name]);
  return rows.length > 0 ? path.join(cwd, REVIEW_FILES_DIR, hash, name) : undefined;
};

export interface ReviewPullRequest { number: number; url: string; title: string; html: string }

// Undefined unless the review targets a pull request that main has merged.
export const reviewPullRequest = async (cwd: string, hash: string, { github, repo }: { github: ReturnType<typeof gh.client>; repo: string }): Promise<ReviewPullRequest | undefined> => {
  const [row] = await database(cwd).query("SELECT target, sha FROM review_files WHERE hash = ?", [hash]);
  if (row?.target !== "pr" || typeof row.sha !== "string" || row.sha === "") { return; }
  const number = (await mergedBy(cwd, row.sha))?.number;
  if (number === undefined) { return; }
  const { url, title, body, bodyHtml } = await gh.pullRequestBody(github, repo, number);
  return { number, url, title, html: bodyHtml ?? marked.parse(body, { async: false }) };
};

const reviewer = async (cwd: string) => (await git(cwd, ["config", "user.name"]).catch(() => "")) || userInfo().username;

const day = (now: Date) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

// tf pulls main in the checkout, so the edit is committed onto origin/main with a scratch index and pushed to a
// branch of its own; no checkout is touched (#1460).
const pushReviewed = async (cwd: string, hash: string, text: string, now: Date) => {
  const file = `${REVIEW_FILES_DIR}/${hash}/comment.toml`;
  const reviewed = stringify({ reviewed: { by: await reviewer(cwd), on: new TomlDate(day(now)) } });
  const scratch = await mkdtemp(path.join(tmpdir(), "tf-review-"));
  const env = { ...process.env, GIT_INDEX_FILE: path.join(scratch, "index"), GIT_TERMINAL_PROMPT: "0" };
  try {
    const main = await git(cwd, ["rev-parse", "--verify", "origin/main^{commit}"]);
    await git(cwd, ["read-tree", main], { env });
    const blob = await git(cwd, ["hash-object", "-w", "--stdin"], { env, input: `${text}${text.endsWith("\n") ? "" : "\n"}\n${reviewed}\n` });
    await git(cwd, ["update-index", "--add", "--cacheinfo", `100644,${blob},${file}`], { env });
    const tree = await git(cwd, ["write-tree"], { env });
    const commit = await git(cwd, ["commit-tree", tree, "-p", main, "-m", `Mark review ${hash} reviewed`], { env });
    await git(cwd, ["push", "origin", `${commit}:refs/heads/${branch(hash)}`], { env });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
};

// `found` is false when origin/main has no such review file to mark. `url` is the PR's, when this call opened one.
export const markReviewFileReviewed = async (cwd: string, hash: string, now = new Date()): Promise<{ found: boolean; url?: string }> => {
  const rows = await database(cwd).query("SELECT 1 FROM review_files WHERE hash = ?", [hash]);
  if (rows.length === 0) { return { found: false }; }
  const text = await git(cwd, ["show", `origin/main:${REVIEW_FILES_DIR}/${hash}/comment.toml`]).catch(() => undefined);
  if (text === undefined) { return { found: false }; }
  if ("reviewed" in parse(text) || (await markedBranches(cwd)).has(branch(hash))) { return { found: true }; }
  await pushReviewed(cwd, hash, text, now);
  const { github, repo } = await signedIn(cwd);
  const { url, nodeId } = await gh.openPullRequest(github, repo, {
    head: branch(hash),
    base: "main",
    title: `Mark review ${hash} reviewed`,
    body: `Records that ${REVIEW_FILES_DIR}/${hash}/comment.toml was reviewed, from the review site.`,
  });
  await gh.enableAutoMerge(github, { nodeId, draft: false });
  return { found: true, url };
};
