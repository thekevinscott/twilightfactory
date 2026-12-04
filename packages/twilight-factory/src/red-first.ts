import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { PullRequestDetail } from "twilight-gh";

const git = async (cwd: string, ...args: string[]) => (await promisify(execFile)("git", args, { cwd })).stdout.trim();

const isTestOrDoc = (file: string) => /(?:^|\/)tests\//.test(file) || file.endsWith(".md");

// The branch's oldest commit past main, as fetched. A branch tf never fetched counts as no evidence.
const firstCommitChangesCode = async (cwd: string, branch: string) => {
  if (branch === "") { return false; }
  try {
    const [first] = (await git(cwd, "rev-list", "--reverse", `origin/main..origin/${branch}`)).split("\n");
    if (!first) { return false; }
    const files = (await git(cwd, "diff-tree", "--no-commit-id", "--name-only", "-r", "--root", first)).split("\n").filter(Boolean);
    return files.some(file => !isTestOrDoc(file));
  } catch {
    return false;
  }
};

// A pull request skipped red-first when its body quotes no failure under Red:, or its first commit holds more than
// the spec (#920). Display only.
export const skippedRedFirst = async (cwd: string, { body, headRef }: PullRequestDetail) =>
  !/^Red:/m.test(body) || (await firstCommitChangesCode(cwd, headRef));
