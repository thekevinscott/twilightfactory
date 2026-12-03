import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Config } from "./config.js";
import { lastReviewedCommit, REVIEWS_DIR } from "./reviews.js";

const git = async (cwd: string, ...args: string[]) => (await promisify(execFile)("git", args, { cwd })).stdout.trim();

export interface ReviewSize {
  chunks: number;
  max: number;
}

export const reviewSize = (config: Config): ReviewSize => ({
  chunks: Number(process.env.TF_REVIEW_CHUNKS) || 4,
  max: Number(process.env.TF_REVIEW_MAX_LOC) || config.review_chunk_size,
});

// Lines added plus deleted on origin/main since the newest reviewed commit. No record means nothing to count yet.
export const unreviewedLines = async (cwd: string): Promise<number> => {
  const root = await git(cwd, "rev-parse", "--show-toplevel");
  const newest = await lastReviewedCommit(root);
  if (!newest) { return 0; }
  const stat = await git(root, "diff", "--shortstat", newest, "refs/remotes/origin/main", "--", ".", `:(exclude)${REVIEWS_DIR}`);
  const count = (word: string) => Number(new RegExp(`(\\d+) ${word}`).exec(stat)?.[1] ?? 0);
  return count("insertion") + count("deletion");
};

export const isFull = (lines: number, { max }: ReviewSize) => lines >= max;

const boxes = (lines: number, size: ReviewSize) => {
  const filled = Math.min(size.chunks, Math.floor((lines * size.chunks) / size.max));
  return `review ${"▰".repeat(filled)}${"▱".repeat(size.chunks - filled)}`;
};

export const reviewBar = (lines: number, size: ReviewSize) => {
  const bar = `${boxes(lines, size)} ${lines}/${size.max}`;
  return isFull(lines, size) ? `${bar} full` : bar;
};

const thousands = (lines: number) => (lines < 10_000 ? `${Number((lines / 1000).toFixed(1))}k` : `${Math.round(lines / 1000)}k`);

// The Claude Code mod's narrow row: over the maximum, `27946/1000` read as nonsense (#710), so it says how many lines.
export const shortReviewBar = (lines: number, size: ReviewSize) => ({
  text: isFull(lines, size) ? `${boxes(lines, size)} ${thousands(lines)} lines` : reviewBar(lines, size),
  bare: boxes(lines, size),
});
