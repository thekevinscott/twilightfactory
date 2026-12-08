import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type * as gh from "twilight-gh";
import { PushRefused } from "./push-refused.js";

export type Action = () => Promise<void>;

export const nothing: Action = async () => undefined;

export type GitHub = ReturnType<typeof gh.client>;

export const git = async (cwd: string, ...args: string[]) =>
  (await promisify(execFile)("git", args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } })).stdout.trim();

// The merge of the remote branch conflicted and was aborted; the agent restarts to resolve it (#1040).
export class MergeConflict extends Error {}

// Git prints this whenever the push reached a decision; a push that never got there, such as offline, keeps throwing
// so it doesn't use up the agent's tries.
const REFUSED = "failed to push some refs";

const refused = (error: unknown) =>
  String(error).includes(REFUSED) ? new PushRefused(String((error as { stderr?: unknown }).stderr ?? error).trim(), { cause: error }) : error;

const landed = async (dir: string, branch: string) => {
  const [remote = ""] = (await git(dir, "ls-remote", "origin", `refs/heads/${branch}`).catch(() => "")).split(/\s/);
  if (remote === "" || remote !== (await git(dir, "rev-parse", "HEAD"))) { return false; }
  await git(dir, "fetch", "-q", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`).catch(() => undefined);
  return true;
};

// A push refused on a stale expected value, after another push of the same commit landed, is delivered (#1534).
const pushHead = async (dir: string, branch: string) => {
  try {
    return await git(dir, "push", "-q", "origin", `HEAD:refs/heads/${branch}`);
  } catch (error) {
    if (String(error).includes(REFUSED) && (await landed(dir, branch))) { return ""; }
    throw error;
  }
};

// Agents have no GitHub access, so tf pushes what they committed. A branch that moved under the agent, or a commit it
// rewrote after a push, gets the remote merged in; otherwise the push fails on every tick and nothing delivers (#1038).
export const push = async (dir: string, branch: string) => {
  try {
    return await pushHead(dir, branch);
  } catch (error) {
    if (!String(error).includes("[rejected]")) { throw refused(error); }
  }
  await git(dir, "fetch", "-q", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`);
  try {
    await git(dir, "merge", "-q", "--no-edit", `origin/${branch}`);
  } catch (error) {
    await git(dir, "merge", "--abort").catch(() => undefined);
    throw new MergeConflict(`merging origin/${branch} conflicts`, { cause: error });
  }
  return pushHead(dir, branch).catch(error => { throw refused(error); });
};

export const pushed = async (dir: string, branch: string) => {
  const remote = await git(dir, "rev-parse", "-q", "--verify", `refs/remotes/origin/${branch}`).catch(() => undefined);
  return remote !== undefined && remote === (await git(dir, "rev-parse", "HEAD"));
};

// A train lands only by fast-forwarding main to the head its green run tested; GitHub then marks its pull requests merged (#1729).
export const landTrain = async (dir: string, train: string, run: Pick<gh.Run, "status" | "conclusion" | "headSha"> | null) => {
  await git(dir, "fetch", "-q", "origin", "+refs/heads/main:refs/remotes/origin/main", `+refs/heads/${train}:refs/remotes/origin/${train}`);
  const head = await git(dir, "rev-parse", `refs/remotes/origin/${train}`);
  if (!(run && run.status === "completed" && run.conclusion === "success" && run.headSha === head)) { return false; }
  const fastForward = await git(dir, "merge-base", "--is-ancestor", "refs/remotes/origin/main", head).then(() => true, () => false);
  if (!fastForward) { return false; }
  await git(dir, "push", "-q", "origin", `${head}:refs/heads/main`).catch(error => { throw refused(error); });
  return true;
};
