import { execFile } from "node:child_process";
import { access, readdir, readFile, readlink, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { RecentPullRequest } from "twilight-gh";
import { processAlive } from "./agent-requests.js";
import { hungMs, idle, issueBranch, SCHEDULED_BRANCH_PREFIX } from "./agent-worktree.js";
import { loadConfig } from "./config.js";

const git = async (cwd: string, ...args: string[]) =>
  (await promisify(execFile)("git", args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } })).stdout.trim();

const failure = (error: unknown) =>
  ((error as { stderr?: string }).stderr?.trim() || (error instanceof Error ? error.message : String(error))).split("\n")[0];

// Marks the process output that follows it, so a reader can tell it from tf's own reasons (#852).
const gitFailed = (error: unknown) => `git failed: ${failure(error)}`;

interface Worktree {
  path: string;
  branch?: string;
  // Its `.git` is gone, so git commands in it reach the main checkout instead (#1422).
  prunable?: boolean;
}

// The main checkout is always listed first.
export const worktrees = async (cwd: string): Promise<Worktree[]> =>
  (await git(cwd, "worktree", "list", "--porcelain")).split("\n\n").map(block => {
    const lines = block.split("\n");
    const worktree = lines.find(line => line.startsWith("worktree "))!.slice("worktree ".length);
    const branch = lines.find(line => line.startsWith("branch refs/heads/"))?.slice("branch refs/heads/".length);
    return { path: worktree, branch, prunable: lines.some(line => line.startsWith("prunable")) };
  });

const inside = (dir: string, target: string) => target === dir || target.startsWith(`${dir}/`);

// Every process whose cwd is in the worktree: a shell, an agent, a test run.
// Linux only; elsewhere this throws.
export const processesIn = async (dir: string): Promise<number[]> => {
  const found: number[] = [];
  const entries = await readdir("/proc");
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) { continue; }
    try {
      if (inside(dir, await readlink(`/proc/${entry}/cwd`))) { found.push(Number(entry)); }
    } catch {
      // Gone, or another user's.
    }
  }
  return found;
};

const processIn = async (dir: string): Promise<number | undefined> => (await processesIn(dir))[0];

const AGENT_STATE_FILES = [".state/pr/agent.json", ".state/agent/agent.json"];

// The agent machine's state file, which the mod keeps while its subagent runs (#906).
const workingAgent = async (dir: string) => {
  for (const file of AGENT_STATE_FILES) {
    const state = await readFile(path.join(dir, file), "utf8").then(text => JSON.parse(text) as { state?: string; pid?: number }, () => undefined);
    if (state?.state === "working" && processAlive(state.pid)) { return file; }
  }
};

const reasonToKeep = async (main: string, { path: dir, branch, prunable }: Worktree & { branch: string }) => {
  if (!prunable && (await git(dir, "status", "--porcelain"))) { return "uncommitted changes"; }
  if ((await git(main, "rev-list", "--count", `refs/heads/${branch}`, "--not", "--remotes")) !== "0") { return "unpushed commits"; }
  let pid: number | undefined;
  try {
    pid = await processIn(dir);
  } catch (error) {
    return `process check failed: ${failure(error)}`;
  }
  if (pid !== undefined) { return `a process is running in it (pid ${pid})`; }
  const agent = await workingAgent(dir);
  if (agent) { return `its agent is working (${agent})`; }
  // A Claude Code subagent runs in its parent's process, so between commands only its changes show it is there (#687).
  if (!(prunable || (await idle(dir)))) { return `it changed in the last ${Math.round(hungMs() / 60_000)} min, so an agent may still be working in it`; }
};

const succeeds = (cwd: string, ...args: string[]) => git(cwd, ...args).then(() => true, () => false);

export interface ClosedPullRequest {
  number: number;
  merged: boolean;
}

// The newest pull request per branch, from the 100 most recently updated; older ones fall back to git.
export const closedBranches = (recent: RecentPullRequest[]) => {
  const seen = new Set<string>();
  const closed = new Map<string, ClosedPullRequest>();
  for (const pr of recent) {
    if (seen.has(pr.head.ref)) { continue; }
    seen.add(pr.head.ref);
    if (pr.closed_at !== null) { closed.set(pr.head.ref, { number: pr.number, merged: pr.merged_at !== null }); }
  }
  return closed;
};

// Why a worktree may go: its newest pull request closed, or its pushed branch is already in main.
// A branch never pushed is someone's new work, even when it still points at main.
const done = async (main: string, branch: string, pr: ClosedPullRequest | undefined) => {
  if (pr) { return { label: `#${pr.number} ${pr.merged ? "merged" : "closed"}`, merged: pr.merged }; }
  const pushed = await succeeds(main, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`);
  if (pushed && (await succeeds(main, "merge-base", "--is-ancestor", `refs/heads/${branch}`, "refs/remotes/origin/main"))) {
    return { label: `${branch} merged into main`, merged: true };
  }
};

const remove = async (main: string, worktree: Worktree & { branch: string }, merged: boolean) => {
  const name = path.relative(main, worktree.path);
  const reason = await reasonToKeep(main, worktree);
  if (reason) { return `kept ${name}: ${reason}`; }
  try {
    if (worktree.prunable) {
      // A removal cut short, as by a loop restart, leaves the directory without its `.git`; `git worktree remove` refuses that (#1422).
      await rm(worktree.path, { recursive: true, force: true });
      await git(main, "worktree", "prune");
    } else {
      await git(main, "worktree", "remove", worktree.path);
    }
  } catch (error) {
    return `kept ${name}: ${gitFailed(error)}`;
  }
  try {
    // reasonToKeep has checked that every commit is on the remote, so a closed branch can go unmerged.
    await git(main, "branch", merged ? "-d" : "-D", worktree.branch);
  } catch (error) {
    return `removed ${name}, kept branch ${worktree.branch}: ${gitFailed(error)}`;
  }
  return `removed ${name} and branch ${worktree.branch}`;
};

// A subagent's issue-<N>-<suffix> goes with its parent's pull request, since it never has one of its own (#1654).
const SUBAGENT_BRANCH = /^issue-(?<issue>\d+)-./;
const parentBranch = (branch: string) => {
  const issue = SUBAGENT_BRANCH.exec(branch)?.groups?.issue;
  return issue ? issueBranch(Number(issue)) : undefined;
};

// One git write on the repository at a time: tf's sweeps, pulls and worktrees.
let queue: Promise<unknown> = Promise.resolve();
export const serially = <T>(task: () => Promise<T>): Promise<T> => {
  const next = queue.then(task, task);
  queue = next.catch(() => null);
  return next;
};

// `closed` maps a branch to its newest pull request, when that one is closed. Branches with an open one are absent.
export const sweepWorktrees = (cwd: string, closed: Map<string, ClosedPullRequest>): Promise<string[]> =>
  serially(async () => {
    const [main, ...rest] = await worktrees(cwd);
    const root = path.join(main!.path, ".worktrees");
    // Brings in merges, so `git branch -d` sees a branch as merged into its upstream.
    await git(main!.path, "fetch", "origin").catch(() => undefined);
    const lines: string[] = [];
    for (const worktree of rest) {
      const { branch } = worktree;
      // A scheduled agent's worktree holds the state file that dates its last run, so it stays between runs.
      if (!(branch && inside(root, worktree.path)) || branch.startsWith(SCHEDULED_BRANCH_PREFIX)) { continue; }
      const parent = parentBranch(branch);
      const why = await done(main!.path, branch, closed.get(branch) ?? (parent ? closed.get(parent) : undefined));
      // Merged into its parent's branch, not main, so `git branch -d` would refuse it; reasonToKeep has checked it is pushed.
      if (why) { lines.push(`${why.label}: ${await remove(main!.path, { ...worktree, branch }, why.merged && !parent)}`); }
    }
    return lines;
  });

// A build's first line is its banner, like `$ wireit`; the error line says why it failed (#829).
const buildFailure = (error: unknown) => {
  const { stdout = "", stderr = "" } = error as { stdout?: string; stderr?: string };
  const lines = (text: string) => text.split("\n").map(line => line.trim()).filter(Boolean);
  return [...lines(stderr), ...lines(stdout)].find(line => /\berror\b/i.test(line)) ?? lines(stderr).at(-1) ?? lines(stdout).at(-1) ?? failure(error);
};

let building = false;
// True while after_pull runs: its build changes tf's code a package at a time (#1174).
export const afterPullRunning = () => building;

const afterPull = async (cwd: string): Promise<{ line: string; built: boolean } | undefined> => {
  const command = (await loadConfig(cwd).catch(() => undefined))?.after_pull;
  if (!command) { return undefined; }
  building = true;
  try {
    await promisify(execFile)("sh", ["-c", command], { cwd: await git(cwd, "rev-parse", "--show-toplevel") });
  } catch (error) {
    return { line: `after_pull failed: ${buildFailure(error)}`, built: false };
  } finally {
    building = false;
  }
  return { line: `ran after_pull: ${command}`, built: true };
};

// Fast-forwards the checkout tf runs from. `lines` are the ones to show, none when main was already current.
// `built` says after_pull ran and finished, so tf's code on disk is whole again (#464).
export const pullMain = (cwd: string): Promise<{ lines: string[]; built: boolean }> =>
  serially(async () => {
    const branch = await git(cwd, "rev-parse", "--abbrev-ref", "HEAD");
    if (branch !== "main") { return { lines: [`did not pull main: the checkout is on ${branch}`], built: false }; }
    const before = await git(cwd, "rev-parse", "HEAD");
    if (!(await git(cwd, "config", "branch.main.merge").catch(() => ""))) {
      return { lines: ["did not pull main: There is no tracking information for main"], built: false };
    }
    // A local edit doesn't block the pull: git refuses only when the incoming commits touch an edited file (#1742).
    // Merges the upstream ref, not FETCH_HEAD, which overlapping fetches can fill with several heads (#732).
    try {
      await git(cwd, "fetch", "--quiet", "--no-write-fetch-head");
      await git(cwd, "merge", "--ff-only", "--quiet", "@{upstream}");
    } catch (error) {
      return { lines: [`did not pull main: ${failure(error)}`], built: false };
    }
    if ((await git(cwd, "rev-parse", "HEAD")) === before) { return { lines: [], built: false }; }
    const pulled = `pulled main to ${await git(cwd, "rev-parse", "--short", "HEAD")}`;
    const ran = await afterPull(cwd);
    return ran ? { lines: [pulled, ran.line], built: ran.built } : { lines: [pulled], built: false };
  });

export const GREEN_WORKTREE = ".worktrees/green";

const has = (cwd: string, ...args: string[]) => git(cwd, ...args).then(() => true, () => false);

// Where `ref` points as of the last fetch, or "" when it doesn't exist.
export const fetchedRef = (cwd: string, ref: string) => git(cwd, "rev-parse", "--verify", "--quiet", ref).catch(() => "");

// Checks out main's last green commit in .worktrees/green, detached, and runs after_pull there: `tf run` runs from that
// build when run_from is "green" (#1698). It only moves forward, so an older green run never takes it back.
export const followGreen = (cwd: string, sha: string): Promise<{ lines: string[]; built: boolean }> =>
  serially(async () => {
    const root = await git(cwd, "rev-parse", "--show-toplevel");
    const dir = path.join(root, GREEN_WORKTREE);
    const short = sha.slice(0, 7);
    try {
      if (!(await has(root, "cat-file", "-e", `${sha}^{commit}`))) { await git(root, "fetch", "--quiet", "--no-write-fetch-head"); }
      if (!(await access(path.join(dir, ".git")).then(() => true, () => false))) {
        await git(root, "worktree", "add", "--quiet", "--detach", dir, sha);
      } else if (await has(dir, "merge-base", "--is-ancestor", sha, "HEAD")) {
        return { lines: [], built: false };
      } else {
        await git(dir, "checkout", "--quiet", "--detach", sha);
      }
    } catch (error) {
      return { lines: [`did not check out ${short} in ${GREEN_WORKTREE}: ${failure(error)}`], built: false };
    }
    const checkedOut = `checked out ${short} in ${GREEN_WORKTREE}`;
    const ran = await afterPull(dir);
    return ran ? { lines: [checkedOut, ran.line], built: ran.built } : { lines: [checkedOut], built: false };
  });

// tf pulls main within a minute or two of a merge, so main still behind origin/main past this means the pull failed.
const PULL_GRACE_MS = 5 * 60_000;

// The commits main lacks from origin/main, once the oldest landed long enough ago that tf should have pulled it (#706).
export const behindOrigin = async (cwd: string, now = Date.now()) => {
  const missing = (await git(cwd, "log", "--format=%ct", "main..origin/main").catch(() => "")).split("\n").filter(Boolean);
  const oldest = Math.min(...missing.map(Number)) * 1000;
  return missing.length > 0 && now - oldest > PULL_GRACE_MS ? missing.length : undefined;
};
