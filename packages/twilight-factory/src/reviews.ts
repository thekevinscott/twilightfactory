import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { DirSQL } from "dirsql";
import * as gh from "twilight-gh";
import { parse } from "yaml";

// One markdown file per review: `reviews/<YYYY-MM-DD>-<short sha>.md`, frontmatter `commit: <sha>`
// (the main commit the review covered up to), comments in the body. Shared with the review bar (#178).
export const REVIEWS_DIR = "reviews";

const git = async (cwd: string, args: string[], env: Record<string, string> = {}) =>
  (await promisify(execFile)("git", args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env } })).stdout.trim();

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

export interface ReviewComment {
  file: string;
  line: number;
  text: string;
}

export interface Review {
  from: string;
  to: string;
  tests: ReviewComment[];
  // tuicr's numbered comment lines, as it exported them.
  src: string;
}

const localDate = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

export const reviewMarkdown = ({ from, to, tests, src }: Review): string =>
  [
    "---",
    `commit: ${to}`,
    "---",
    "",
    `Review of ${from.slice(0, 7)}..${to.slice(0, 7)}.`,
    "",
    "## Tests",
    "",
    ...(tests.length > 0 ? tests.map(({ file, line, text }) => `- \`${file}:${line}\` - ${text}`) : ["No comments."]),
    "",
    "## src",
    "",
    src.trim() || "No comments.",
    "",
  ].join("\n");

export interface Saved {
  file: string;
  branch: string;
  number: number;
}

// Commits the record on top of `to` without touching the checkout's index or working tree, pushes it to
// its own branch and opens a pull request, so the record lands on main like any other change.
export const saveReview = async (
  cwd: string,
  github: ReturnType<typeof gh.client>,
  repo: string,
  review: Review,
  now = new Date(),
): Promise<Saved> => {
  const name = `${localDate(now)}-${review.to.slice(0, 7)}`;
  const file = `${REVIEWS_DIR}/${name}.md`;
  const branch = `review-${name}`;
  const scratch = await mkdtemp(path.join(tmpdir(), "tf-review-"));
  const record = path.join(scratch, "record.md");
  await writeFile(record, reviewMarkdown(review));
  const index = { GIT_INDEX_FILE: path.join(scratch, "index") };
  const blob = await git(cwd, ["hash-object", "-w", record]);
  await git(cwd, ["read-tree", review.to], index);
  await git(cwd, ["update-index", "--add", "--cacheinfo", `100644,${blob},${file}`], index);
  const tree = await git(cwd, ["write-tree"], index);
  const commit = await git(cwd, ["commit-tree", tree, "-p", review.to, "-m", `Review up to ${review.to.slice(0, 7)}`]);
  await git(cwd, ["push", "--quiet", "origin", `${commit}:refs/heads/${branch}`]);
  const [owner, repoName] = repo.split("/") as [string, string];
  const { data } = await github.rest.pulls.create({
    owner,
    repo: repoName,
    head: branch,
    base: "main",
    title: `Review up to ${review.to.slice(0, 7)}`,
    body: `Adds \`${file}\`, written by tf's review view.`,
  });
  await gh.enableAutoMerge(github, { nodeId: data.node_id, draft: data.draft ?? false });
  return { file, branch, number: data.number };
};
