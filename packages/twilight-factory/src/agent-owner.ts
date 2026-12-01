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

// tf owns the agent until its PR is green: whenever the agent stops short of that, tf resumes the same session.
export const agentOwner = (pi: ExtensionAPI, name: string, onChange: () => void) => {
  let agent: { id?: string; live: boolean; resumes: number; asked: boolean } | undefined;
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
  return {
    started: () => agent !== undefined,
    working: () => agent?.live ?? false,
    asked: () => agent?.asked ?? false,
    // The agent's latest run, kept after it stops so it can still be opened.
    runId: () => agent?.id,
    start: (cwd: string, task: string) => {
      agent = { live: true, resumes: 0, asked: false };
      return launch(agent, done => startAgent(pi, name, cwd, task, done));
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
    // Resumes a stopped agent with what `followUp` says it missed; out of resumes, `ask` hands it to Kevin.
    resume: async (followUp: () => Promise<string | undefined>, ask: (resumes: number) => Promise<void>) => {
      const current = agent;
      if (current?.id === undefined) { return; }
      const { id } = current;
      const message = await followUp();
      if (message === undefined) { return; }
      if (current.resumes >= MAX_RESUMES) {
        current.asked = true;
        await ask(current.resumes);
        return;
      }
      current.resumes += 1;
      await launch(current, done => resumeAgent(pi, name, id, message, done));
    },
  };
};
