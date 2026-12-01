import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as gh from "twilight-gh";
import { resumeAgent, startAgent } from "./subagents.js";

// Resumes after the first session, before tf hands the issue to Kevin.
export const MAX_RESUMES = 3;

type GitHub = ReturnType<typeof gh.client>;

const failed = (run: gh.Run) => run.status === "completed" && (run.conclusion === "failure" || run.conclusion === "timed_out");

// What to tell a stopped agent, or nothing while the PR that fixes its issues is green, merged or still being tested.
export const pullRequestFollowUp = async (
  github: GitHub,
  repo: string,
  issues: number[],
  workflow: string,
  noPullRequest: string,
): Promise<string | undefined> => {
  // By `Fixes #N`, since an agent may name its branch anything.
  const pr = await gh.fixPullRequest(github, repo, issues);
  if (!pr) { return noPullRequest; }
  if (pr.merged) { return undefined; }
  // A run for an older head is one the agent has already answered with a push.
  const prRun = await gh.lastBranchRun(github, repo, pr.branch, workflow);
  if (!prRun || prRun.headSha !== pr.headSha || !failed(prRun)) { return undefined; }
  return `The ${workflow} run on PR #${pr.number} failed: run ${prRun.id} at ${prRun.headSha}, ${prRun.url}. Read \`gh run view ${prRun.id} --log-failed\`, fix it, and push to ${pr.branch}.`;
};

// How many rounds an agent has had, and whether tf has already handed it to Kevin.
export interface Rounds {
  read: () => Promise<{ resumes: number; asked: boolean }>;
  mark: (resumes: number) => Promise<void>;
  ask: (resumes: number) => Promise<void>;
}

// Rounds counted in `count`, which lasts as long as this tf. tf stops tending an agent once it asks Kevin.
export const roundsInMemory = (count: { resumes: number }, ask: (resumes: number) => Promise<void>): Rounds => ({
  read: () => Promise.resolve({ resumes: count.resumes, asked: false }),
  mark: () => {
    count.resumes += 1;
    return Promise.resolve();
  },
  ask,
});

const RESUMED = "<!-- tf:resumed -->";
const ASKED = "<!-- tf:asked -->";

// Rounds kept as marked comments on the issues, so the cap outlasts a restart.
export const roundsOnIssues = (github: GitHub, repo: string, issues: number[], ask: (resumes: number) => string): Rounds => {
  const commentOnAll = async (body: string) => {
    await Promise.all(issues.map(issue => gh.commentOnIssue(github, repo, issue, body)));
  };
  return {
    read: async () => {
      const comments = await Promise.all(issues.map(issue => gh.issueComments(github, repo, issue)));
      return {
        resumes: Math.max(0, ...comments.map(bodies => bodies.filter(body => body.includes(RESUMED)).length)),
        asked: comments.some(bodies => bodies.some(body => body.includes(ASKED))),
      };
    },
    mark: resumes => commentOnAll(`tf resumed the agent on this issue (${resumes + 1} of ${MAX_RESUMES}).\n\n${RESUMED}`),
    ask: resumes => commentOnAll(`${ask(resumes)}\n\n${ASKED}`),
  };
};

// tf owns the agent until its PR is green: whenever the agent stops short of that, tf resumes the same session.
export const agentOwner = (pi: ExtensionAPI, name: string, onChange: () => void) => {
  let agent: { id?: string; live: boolean; asked: boolean } | undefined;
  let busy = false;
  const launch = async (current: NonNullable<typeof agent>, call: (done: () => void) => Promise<string | undefined>) => {
    current.live = true;
    const done = () => {
      current.live = false;
      onChange();
    };
    const id = await call(done).catch((error: unknown) => {
      done();
      throw error;
    });
    if (id !== undefined) { current.id = id; }
  };
  // Marks one more round, or, out of rounds, hands the agent to Kevin once.
  const grant = async (current: NonNullable<typeof agent>, rounds: Rounds) => {
    const { resumes, asked } = await rounds.read();
    if (asked || resumes >= MAX_RESUMES) {
      current.asked = true;
      if (!asked) { await rounds.ask(resumes); }
      return false;
    }
    await rounds.mark(resumes);
    return true;
  };
  return {
    started: () => agent !== undefined,
    working: () => agent?.live ?? false,
    asked: () => agent?.asked ?? false,
    // The agent's latest run, kept after it stops so it can still be opened.
    runId: () => agent?.id,
    start: (cwd: string, task: string) => {
      agent = { live: true, asked: false };
      return launch(agent, done => startAgent(pi, name, cwd, task, done));
    },
    // Starts a new session on work an earlier tf left, as one more round.
    takeOver: async (cwd: string, task: string, rounds: Rounds) => {
      const current = { live: false, asked: false };
      const granted = await grant(current, rounds);
      agent = current;
      if (granted) { await launch(current, done => startAgent(pi, name, cwd, task, done)); }
    },
    // Runs `work` unless the agent is at work, tf already asked Kevin, or an earlier tend is still going.
    tend: async (work: () => Promise<void>) => {
      if (busy || agent?.live || agent?.asked) { return; }
      busy = true;
      try {
        await work();
      } finally {
        busy = false;
      }
    },
    // Resumes a stopped agent with what `followUp` says it missed, while `rounds` allows.
    resume: async (followUp: () => Promise<string | undefined>, rounds: Rounds) => {
      const current = agent;
      if (current?.id === undefined) { return; }
      const { id } = current;
      const message = await followUp();
      if (message === undefined) { return; }
      if (!(await grant(current, rounds))) { return; }
      await launch(current, done => resumeAgent(pi, name, id, message, done));
    },
  };
};
