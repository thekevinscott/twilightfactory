import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type * as gh from "twilight-gh";

export type Action = () => Promise<void>;

export const nothing: Action = async () => undefined;

export type GitHub = ReturnType<typeof gh.client>;

export const git = async (cwd: string, ...args: string[]) =>
  (await promisify(execFile)("git", args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } })).stdout.trim();

// The merge of the remote branch conflicted and was aborted; the agent restarts to resolve it (#1040).
export class MergeConflict extends Error {}

const pushHead = (dir: string, branch: string) => git(dir, "push", "-q", "origin", `HEAD:refs/heads/${branch}`);

// Agents have no GitHub access, so tf pushes what they committed. A branch that moved under the agent, or a commit it
// rewrote after a push, gets the remote merged in; otherwise the push fails on every tick and nothing delivers (#1038).
export const push = async (dir: string, branch: string) => {
  try {
    return await pushHead(dir, branch);
  } catch (error) {
    if (!String(error).includes("[rejected]")) { throw error; }
  }
  await git(dir, "fetch", "-q", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`);
  try {
    await git(dir, "merge", "-q", "--no-edit", `origin/${branch}`);
  } catch (error) {
    await git(dir, "merge", "--abort").catch(() => undefined);
    throw new MergeConflict(`merging origin/${branch} conflicts`, { cause: error });
  }
  return pushHead(dir, branch);
};

export const pushed = async (dir: string, branch: string) => {
  const remote = await git(dir, "rev-parse", "-q", "--verify", `refs/remotes/origin/${branch}`).catch(() => undefined);
  return remote !== undefined && remote === (await git(dir, "rev-parse", "HEAD"));
};
