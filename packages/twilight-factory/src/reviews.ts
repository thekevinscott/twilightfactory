import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { database } from "./dirsql.js";

// One markdown file per review: `reviews/<YYYY-MM-DD>-<short sha>.md`, frontmatter `commit: <sha>`
// (the main commit the review covered up to), comments in the body. Shared with the review bar (#178).
export const REVIEWS_DIR = "reviews";

const git = async (cwd: string, args: string[]) =>
  (await promisify(execFile)("git", args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } })).stdout.trim();

// The newest record is the one whose commit is newest in history, as the review bar (#178) counts it.
export const lastReviewedCommit = async (cwd: string): Promise<string | undefined> => {
  const rows = await database(cwd).query("SELECT DISTINCT sha FROM reviews");
  const shas = rows.map(({ sha }) => sha as string);
  if (shas.length === 0) { return undefined; }
  return (await git(cwd, ["rev-list", "--topo-order", "-n1", "--ignore-missing", ...shas])) || undefined;
};
