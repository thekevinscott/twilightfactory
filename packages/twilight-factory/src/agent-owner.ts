import type { StartAgent } from './agent-host.js';
import * as gh from 'twilight-gh';
import { alive, idle, markActive, stopIn } from './agent-worktree.js';

// New agents after the first, before tf hands the issue to Kevin.
export const MAX_RESUMES = 3;

type GitHub = ReturnType<typeof gh.client>;

const failed = (run: gh.Run) => run.status === 'completed' && (run.conclusion === 'failure' || run.conclusion === 'timed_out');

// What to tell a stopped agent, or nothing while the PR that fixes its issues is green, merged or still being tested.
export const pullRequestFollowUp = async (
  github: GitHub,
  repo: string,
  issues: number[],
  workflow: string,
  noPullRequest: string,
  timedOut?: gh.TimedOut,
): Promise<string | undefined> => {
  // By `Fixes #N`, since an agent may name its branch anything.
  const pr = await gh.fixPullRequest(github, repo, issues);
  if (!pr) {
    return noPullRequest;
  }
  if (pr.merged) {
    return undefined;
  }
  // A run for an older head is one the agent has already answered with a push.
  const prRun = await gh.lastBranchRun(github, repo, pr.branch, workflow, timedOut);
  if (!prRun || prRun.headSha !== pr.headSha || !failed(prRun)) {
    return undefined;
  }
  return `The ${workflow} run on PR #${pr.number} failed: run ${prRun.id} at ${prRun.headSha}, ${prRun.url}. Read its logs with \`tf_run_logs\`, fix it, and push to ${pr.branch}.`;
};

// One open PR per issue: the newest ready one stays, as it is the one tf follows. A draft goes ready on the next tick, so tf leaves it until then.
// One read of the open list for every issue, so an idle refresh costs nothing (#1377).
export const closeSuperseded = async (github: GitHub, repo: string, issues: number[]) => {
  if (issues.length === 0) {
    return;
  }
  const open = (await gh.openPullRequests(github, repo)).filter(pr => !pr.draft);
  for (const issue of issues) {
    const [kept, ...older] = open.filter(pr => pr.closes.includes(issue));
    for (const pr of older) {
      await gh.closePullRequest(
        github,
        repo,
        pr.number,
        `tf keeps one open pull request per issue: #${kept?.number} is the newer one that fixes #${issue}, so this one closes.`,
      );
    }
  }
};

export type AgentPhase = 'fixing' | 'question' | 'waiting';

// tf's comments on an agent's issues are the count of agents it started there, so a restart keeps it.
const RESUMED = '<!-- tf:resumed -->';
export const ASKED = '<!-- tf:asked -->';
// Only a marker on a line of its own counts, as tf writes it: one quoted in prose or code is not tf's (#515).
const hasMarker = (body: string, marker: string) => {
  let fenced = false;
  for (const text of body.split(/\r?\n/)) {
    const line = text.trim();
    if (line.startsWith('```') || line.startsWith('~~~')) {
      fenced = !fenced;
    } else if (!fenced && line === marker) {
      return true;
    }
  }
  return false;
};
const marked = (comments: string[], marker: string) => comments.filter(body => hasMarker(body, marker)).length;

// tf has handed the issue to Kevin once it said so in a comment.
export const askedKevin = (comments: string[]) => marked(comments, ASKED) > 0;

const comment = (github: GitHub, repo: string, issues: number[], body: string) =>
  Promise.all(issues.map(issue => gh.commentOnIssue(github, repo, issue, body)));

// For a stopped agent with `followUp` to act on: a new one, started by `start`, or Kevin once tf started MAX_RESUMES.
export const takeOver = async (github: GitHub, repo: string, issues: number[], noun: string, start: () => Promise<void>): Promise<AgentPhase> => {
  const comments = await Promise.all(issues.map(issue => gh.issueComments(github, repo, issue)));
  if (comments.some(askedKevin)) {
    return 'question';
  }
  const resumes = Math.max(0, ...comments.map(bodies => marked(bodies, RESUMED)));
  if (resumes >= MAX_RESUMES) {
    await comment(github, repo, issues, `tf started a new ${noun} ${MAX_RESUMES} times and its fix PR is still not green. Kevin, this needs you.\n\n${ASKED}`);
    return 'question';
  }
  await comment(github, repo, issues, `tf started a new ${noun} on this issue (${resumes + 1} of ${MAX_RESUMES}).\n\n${RESUMED}`);
  await start();
  return 'fixing';
};

// tf owns an agent through its worktree until its PR is green: the processes in it say whether one is at work,
// and the issue's comments how many tf started. A stopped agent is replaced by a fresh one in the same worktree.
// What it keeps is for the screen only: the dirs with an agent starting, and each dir's last run for the inspector.
export const agentOwner = (startAgent: StartAgent, name: string, onDone: (dir: string) => void) => {
  const starting = new Set<string>();
  const busy = new Set<string>();
  const runs = new Map<string, string>();
  const launch = async (dir: string, text: string) => {
    starting.add(dir);
    await markActive(dir);
    const done = () => {
      starting.delete(dir);
      onDone(dir);
    };
    const id = await startAgent(name, dir, text, done).catch((error: unknown) => {
      done();
      throw error;
    });
    if (id !== undefined) {
      runs.set(dir, id);
    }
  };
  return {
    launch,
    starting: (dir: string) => starting.has(dir),
    runId: (dir: string) => runs.get(dir),
    // An agent that changed nothing in its worktree for too long is stopped; the next refresh replaces it.
    atWork: async (dir: string) => {
      if (!(await alive(dir))) {
        return starting.has(dir);
      }
      if (await idle(dir)) {
        await stopIn(dir);
      }
      return true;
    },
    // One at a time per worktree, since each refresh calls it again.
    once: async <T>(key: string, work: () => Promise<T>): Promise<T | undefined> => {
      if (busy.has(key)) {
        return undefined;
      }
      busy.add(key);
      try {
        return await work();
      } finally {
        busy.delete(key);
      }
    },
    takeOver,
  };
};
