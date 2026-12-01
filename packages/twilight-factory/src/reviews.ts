import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { DirSQL } from "dirsql";
import { parse } from "yaml";

// One markdown file per review: `reviews/<YYYY-MM-DD>-<short sha>.md`, frontmatter `commit: <sha>`
// (the main commit the review covered up to), comments in the body. Shared with the review bar (#178).
export const REVIEWS_DIR = "reviews";

const git = async (cwd: string, args: string[]) =>
  (await promisify(execFile)("git", args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } })).stdout.trim();

const frontmatter = (text: string): Record<string, unknown> => {
  const match = /^---\r?\n(?<yaml>[\s\S]*?)\r?\n---/.exec(text);
  const parsed: unknown = match?.groups?.yaml ? parse(match.groups.yaml) : undefined;
  return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
};

// The newest record is the one whose commit is newest in history, as the review bar (#178) counts it.
export const lastReviewedCommit = async (cwd: string): Promise<string | undefined> => {
  const root = path.join(cwd, REVIEWS_DIR);
  if (!existsSync(root)) { return undefined; }
  const db = new DirSQL({
    root,
    tables: [
      {
        name: "reviews",
        ddl: "CREATE TABLE reviews (sha TEXT)",
        glob: "*.md",
        onFile: file => {
          const fields = frontmatter(readFileSync(path.resolve(root, file), "utf8"));
          return typeof fields.commit === "string" ? [{ sha: fields.commit }] : [];
        },
      },
    ],
  });
  let shas: string[];
  try {
    shas = (await db.query("SELECT DISTINCT sha FROM reviews")).map(({ sha }) => sha as string);
  } finally {
    db.close();
  }
  if (shas.length === 0) { return undefined; }
  return (await git(cwd, ["rev-list", "--topo-order", "-n1", "--ignore-missing", ...shas])) || undefined;
};
