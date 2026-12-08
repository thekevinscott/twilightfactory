import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

// A train is its branch: train/<n> on origin, main plus one merge commit per pull request, so tf stores nothing (#1739).

const git = async (cwd: string, ...args: string[]) =>
  (await promisify(execFile)("git", args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } })).stdout.trim();

const branch = (train: number) => `train/${train}`;
const subject = (train: number, pull: number) => `Train ${train}: pull request #${pull}`;

// Merges the pull requests onto main, oldest first; one that conflicts is left out. Returns those on board.
export const buildTrain = async (cwd: string, train: number, pulls: number[]): Promise<number[]> => {
  await git(cwd, "fetch", "-q", "origin", "main");
  const dir = await mkdtemp(path.join(tmpdir(), `tf-train-${train}-`));
  await git(cwd, "worktree", "add", "-q", "--detach", dir, "FETCH_HEAD");
  try {
    const boarded: number[] = [];
    const oldestFirst = pulls.toSorted((a, b) => a - b);
    for (const pull of oldestFirst) {
      await git(dir, "fetch", "-q", "origin", `refs/pull/${pull}/head`);
      try {
        await git(dir, "merge", "-q", "--no-ff", "-m", subject(train, pull), "FETCH_HEAD");
        boarded.push(pull);
      } catch {
        await git(dir, "merge", "--abort").catch(() => undefined);
      }
    }
    await git(dir, "push", "-q", "origin", `HEAD:refs/heads/${branch(train)}`);
    return boarded;
  } finally {
    await git(cwd, "worktree", "remove", "--force", dir);
  }
};

// The pull requests on a train, read back from its merge commits.
export const trainPulls = async (cwd: string, train: number): Promise<number[]> => {
  await git(cwd, "fetch", "-q", "origin", `refs/heads/${branch(train)}`);
  const subjects = (await git(cwd, "log", "--first-parent", "--format=%s", "FETCH_HEAD")).split("\n");
  const prefix = `Train ${train}: pull request #`;
  const end = subjects.findIndex(line => !line.startsWith(prefix));
  return subjects.slice(0, end === -1 ? undefined : end).map(line => Number(line.slice(prefix.length))).reverse();
};

// Moves main to the train only by fast-forward: origin refuses the push once main has moved past the train's base.
export const landTrain = async (cwd: string, train: number): Promise<boolean> => {
  await git(cwd, "fetch", "-q", "origin", `refs/heads/${branch(train)}`);
  return git(cwd, "push", "-q", "origin", "FETCH_HEAD:refs/heads/main").then(() => true, () => false);
};
