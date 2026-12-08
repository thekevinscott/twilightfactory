import { execFile } from "node:child_process";
import { promisify } from "node:util";

const git = async (cwd: string, ...args: string[]) =>
  (await promisify(execFile)("git", args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } })).stdout.trim();

// The PR heads merged into a train, in merge order, read from its own merge commits so nothing is stored (#1730).
export const trainPullRequests = async (cwd: string, main: string, train: string): Promise<string[]> => {
  const merges = await git(cwd, "rev-list", "--first-parent", "--merges", "--reverse", "--parents", `${main}..${train}`);
  return merges.split("\n").filter(Boolean).map(line => line.split(" ")[2]!);
};

// A new train branch from current main with the same PRs merged in the same order; the old train and the PRs' branches stay as they are.
export const rebuildTrain = async (cwd: string, { main, train, branch }: { main: string; train: string; branch: string }): Promise<string> => {
  const heads = await trainPullRequests(cwd, await git(cwd, "merge-base", main, train), train);
  const worktree = `${cwd}/.worktrees/${branch.replaceAll("/", "-")}`;
  await git(cwd, "worktree", "add", "-b", branch, worktree, main);
  try {
    for (const head of heads) { await git(worktree, "merge", "--no-ff", "--no-edit", head); }
    return await git(worktree, "rev-parse", "HEAD");
  } catch (error) {
    await git(cwd, "worktree", "remove", "--force", worktree);
    await git(cwd, "branch", "-D", branch);
    throw error;
  } finally {
    await git(cwd, "worktree", "remove", "--force", worktree).catch(() => undefined);
  }
};
