import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const REVIEWS = "reviews";

const git = async (cwd: string, ...args: string[]) => (await promisify(execFile)("git", args, { cwd })).stdout.trim();

export interface ReviewSize {
  chunks: number;
  max: number;
}

export const reviewSize = (): ReviewSize => ({
  chunks: Number(process.env.TF_REVIEW_CHUNKS) || 4,
  max: Number(process.env.TF_REVIEW_MAX_LOC) || 1000,
});

// The commit each review record says it covered up to, from `commit:` in its frontmatter.
const reviewedCommits = async (root: string): Promise<string[]> => {
  const dir = path.join(root, REVIEWS);
  const files = await readdir(dir).catch(() => []);
  const commits: string[] = [];
  for (const file of files) {
    if (!file.endsWith(".md")) { continue; }
    const text = await readFile(path.join(dir, file), "utf8");
    const frontmatter = /^---\n(?<body>[\s\S]*?)\n---/.exec(text)?.groups?.body ?? "";
    const commit = /^commit:\s*["']?(?<sha>[0-9a-f]{7,40})["']?\s*$/m.exec(frontmatter)?.groups?.sha;
    if (commit) { commits.push(commit); }
  }
  return commits;
};

// Lines added plus deleted on origin/main since the newest reviewed commit. No record means nothing to count yet.
export const unreviewedLines = async (cwd: string): Promise<number> => {
  const root = await git(cwd, "rev-parse", "--show-toplevel");
  const commits = await reviewedCommits(root);
  if (commits.length === 0) { return 0; }
  const newest = await git(root, "rev-list", "--max-count=1", "--topo-order", ...commits);
  const stat = await git(root, "diff", "--shortstat", newest, "refs/remotes/origin/main", "--", ".", `:(exclude)${REVIEWS}`);
  const count = (word: string) => Number(new RegExp(`(\\d+) ${word}`).exec(stat)?.[1] ?? 0);
  return count("insertion") + count("deletion");
};

export const isFull = (lines: number, { max }: ReviewSize) => lines >= max;

export const reviewBar = (lines: number, size: ReviewSize) => {
  const filled = Math.min(size.chunks, Math.floor((lines * size.chunks) / size.max));
  const boxes = [..."■".repeat(filled), ..."□".repeat(size.chunks - filled)].join(" ");
  const bar = `review ${boxes} ${lines}/${size.max}`;
  return isFull(lines, size) ? `${bar} full` : bar;
};
