import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as gh from "twilight-gh";
import { REVIEWS_DIR } from "./reviews.js";
import { signedIn } from "./state.js";

export const reviewRecord = (sha: string, comments: string) =>
  `---\ncommit: ${sha}\n---\n\nKevin marked all of main as of ${sha.slice(0, 7)} reviewed.\n\n${comments.trim() || "No comments."}\n`;

// The record is committed onto the reviewed commit itself with a scratch index: no checkout is touched, and the
// branch adds one new file, so it merges cleanly whatever main has gained since.
const pushRecord = (cwd: string, commit: string, file: string, branch: string, comments: string) => {
  const scratch = mkdtempSync(path.join(tmpdir(), "tf-review-"));
  const env = { ...process.env, GIT_INDEX_FILE: path.join(scratch, "index"), GIT_TERMINAL_PROMPT: "0" };
  const git = (args: string[], input?: string) => execFileSync("git", args, { cwd, env, input, encoding: "utf8" }).trim();
  try {
    git(["read-tree", commit]);
    const blob = git(["hash-object", "-w", "--stdin"], reviewRecord(commit, comments));
    git(["update-index", "--add", "--cacheinfo", `100644,${blob},${file}`]);
    const recorded = git(["commit-tree", git(["write-tree"]), "-p", commit, "-m", `Mark main as of ${commit.slice(0, 7)} reviewed`]);
    git(["push", "origin", `${recorded}:refs/heads/${branch}`]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

// Writes `reviews/<date>-<short sha>.md` for `sha` on a branch of its own and opens a PR with auto-merge on (#880).
export const markReviewed = async (cwd: string, sha: string, comments: string, now = new Date()) => {
  const commit = execFileSync("git", ["rev-parse", "--verify", `${sha}^{commit}`], { cwd, encoding: "utf8" }).trim();
  const short = commit.slice(0, 7);
  const name = `${now.toISOString().slice(0, 10)}-${short}`;
  const branch = `review-${name}`;
  pushRecord(cwd, commit, `${REVIEWS_DIR}/${name}.md`, branch, comments);
  const { github, repo } = await signedIn(cwd);
  const [owner = "", repoName = ""] = repo.split("/");
  const { data } = await github.rest.pulls.create({
    owner,
    repo: repoName,
    head: branch,
    base: "main",
    title: `Mark main as of ${short} reviewed`,
    body: [`Records Kevin's review of main up to ${short}, so the review bar counts from there.`, comments.trim()].filter(Boolean).join("\n\n"),
  });
  await gh.enableAutoMerge(github, { nodeId: data.node_id, draft: false });
  return data.html_url;
};
