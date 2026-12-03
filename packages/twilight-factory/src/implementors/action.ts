import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type * as gh from "twilight-gh";

export type Action = () => Promise<void>;

export const nothing: Action = async () => undefined;

export type GitHub = ReturnType<typeof gh.client>;

export const git = async (cwd: string, ...args: string[]) =>
  (await promisify(execFile)("git", args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } })).stdout.trim();

// Agents have no GitHub access, so tf pushes what they committed.
export const push = (dir: string, branch: string) => git(dir, "push", "-q", "origin", `HEAD:refs/heads/${branch}`);

export const pushed = async (dir: string, branch: string) => {
  const remote = await git(dir, "rev-parse", "-q", "--verify", `refs/remotes/origin/${branch}`).catch(() => undefined);
  return remote !== undefined && remote === (await git(dir, "rev-parse", "HEAD"));
};
