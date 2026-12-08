import { execFile } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import { userInfo } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { marked } from "marked";
import { parse, stringify, TomlDate } from "smol-toml";
import { database } from "./dirsql.js";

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
  images: string[];
  reviewed: boolean;
  reviewedBy: string | null;
  reviewedOn: string | null;
}

// Unreviewed first, then most important.
export const listReviewFiles = async (cwd: string): Promise<ReviewFile[]> => {
  const db = database(cwd);
  const rows = await db.query(
    "SELECT hash, target, sha, file, line, level, comment, reviewed_by, reviewed_on FROM review_files ORDER BY reviewed_on IS NOT NULL, level, hash",
  );
  const images = await db.query("SELECT hash, name FROM review_images ORDER BY name");
  return rows.map(row => ({
    hash: row.hash as string,
    target: row.target as string | null,
    commit: row.sha as string | null,
    file: row.file as string | null,
    line: row.line as number | null,
    level: row.level as number,
    html: marked.parse(row.comment as string, { async: false }),
    images: images.filter(image => image.hash === row.hash).map(image => image.name as string),
    reviewed: row.reviewed_on !== null,
    reviewedBy: row.reviewed_by as string | null,
    reviewedOn: row.reviewed_on as string | null,
  }));
};

// Only names dirsql has seen, so a request never reaches outside `.tf/review/`.
export const reviewImagePath = async (cwd: string, hash: string, name: string) => {
  const rows = await database(cwd).query("SELECT 1 FROM review_images WHERE hash = ? AND name = ?", [hash, name]);
  return rows.length > 0 ? path.join(cwd, REVIEW_FILES_DIR, hash, name) : undefined;
};

const reviewer = async (cwd: string) => {
  const name = await promisify(execFile)("git", ["config", "user.name"], { cwd }).then(
    ({ stdout }) => stdout.trim(),
    () => "",
  );
  return name || userInfo().username;
};

const day = (now: Date) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

// Appends `[reviewed]` to the file in the checkout; committing it is left to whoever works there.
// <FLAG:1> the main checkout gains an uncommitted change, which can stop tf's fast-forward of main if main edits the same file.
export const markReviewFileReviewed = async (cwd: string, hash: string, now = new Date()) => {
  const rows = await database(cwd).query("SELECT 1 FROM review_files WHERE hash = ?", [hash]);
  if (rows.length === 0) { return false; }
  const file = path.join(cwd, REVIEW_FILES_DIR, hash, "comment.toml");
  const text = await readFile(file, "utf8");
  if ("reviewed" in parse(text)) { return true; }
  const reviewed = stringify({ reviewed: { by: await reviewer(cwd), on: new TomlDate(day(now)) } });
  await appendFile(file, `${text.endsWith("\n") ? "" : "\n"}\n${reviewed}\n`);
  return true;
};
