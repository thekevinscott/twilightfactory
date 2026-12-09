import { setTimeout as sleep } from 'node:timers/promises';
import type { Implementor } from 'twilight-state-machine';
import * as gh from 'twilight-gh';
import type { SystemState } from 'twilight-system-machine';
import { failedJobsSection } from '../failed-jobs.js';
import type { Action, GitHub } from './action.js';

export interface SystemContext {
  github: GitHub;
  // Dispatches tests.yml, as the GitHub App when one is set up.
  dispatcher: GitHub;
  repo: string;
  head: string;
  lastRun: gh.Run | null;
  // Why a GO sent no dispatch (#1486).
  skipped?: (reason: string) => void;
  // Resolves once main's run input lists a run newer than lastRun, so the loop's rerun right after a GO sees it (#1887).
  listed?: () => Promise<void>;
  // Milliseconds an action may take before it fails, so a request that never answers can't hold the machine (#1680).
  deadline?: number;
}

const DEADLINE = 120_000;

const runLine = (run: gh.Run) => `${gh.WORKFLOW} run ${run.id} on main failed`;

// Any filer's issue counts, whatever its wording: one naming the run's URL or its commit (#890).
const namesRun = (run: gh.Run) => (issue: { title: string; body: string }) => {
  const text = `${issue.title}\n${issue.body}`.toLowerCase();
  return new RegExp(`/actions/runs/${run.id}(?!\\d)`).test(text) || text.includes(run.headSha.slice(0, 7).toLowerCase());
};

// Two filers, or two passes over a lagging list, can each file (#890, #1075). The lowest number stays open; the others close.
const closeDuplicates = async (github: GitHub, repo: string, named: number[]) => {
  if (named.length < 2) {
    return;
  }
  const first = Math.min(...named);
  for (const number of named) {
    if (number !== first) {
      await gh.closeDuplicateIssue(github, repo, number, first);
    }
  }
};

const issuesNaming = async (github: GitHub, repo: string, run: gh.Run) =>
  (await gh.openRedIssueBodies(github, repo)).filter(namesRun(run)).map(issue => issue.number);

// A mark that can't be read or set, such as a proxy without the fixture, leaves the issue lists to decide.
const marked = (github: GitHub, repo: string, run: gh.Run) => gh.markedRedIssues(github, repo, run.headSha, run.id).catch(() => [] as number[]);

const fileRedIssue = async ({ github, repo, lastRun: run }: SystemContext) => {
  if (!run) {
    return;
  }
  const failedJobs = await failedJobsSection(github, repo, run.id);
  // Read last, right before filing: the machine's own read of the red issues can predate an issue filed for this run (#830).
  const named = [...new Set([...(await issuesNaming(github, repo, run)), ...(await marked(github, repo, run))])];
  if (named.length > 0) {
    await closeDuplicates(github, repo, named);
    return;
  }
  const body = [`${runLine(run)} at ${run.headSha}: ${run.url}`, `Conclusion: ${run.conclusion}`, ...failedJobs].join('\n\n');
  const issue = await gh.createIssue(github, repo, { title: `main is red at ${run.headSha.slice(0, 7)}`, body, labels: [gh.RED_LABEL, 'claim'] });
  await gh.markRedIssue(github, repo, run.headSha, run.id, issue).catch(() => undefined);
  await closeDuplicates(github, repo, [...new Set([issue.number, ...(await issuesNaming(github, repo, run)), ...(await marked(github, repo, run))])]);
};

const dedupeRedIssues = async ({ github, repo, lastRun: run }: SystemContext) => {
  if (!(run && gh.isRed(run))) {
    return;
  }
  await closeDuplicates(github, repo, await issuesNaming(github, repo, run));
};

const actions = (context: SystemContext): Implementor<SystemState, Action> => ({
  GO: async () => {
    const earlier = await gh.dispatchOnce(context.github, context.dispatcher, context.repo, context.head, 'plain');
    if (earlier) {
      context.skipped?.(`${gh.WORKFLOW} was dispatched on ${context.head.slice(0, 7)} at ${earlier.toISOString()}; waiting for GitHub to list its run`);
      return;
    }
    await context.listed?.();
  },
  STOP: () => dedupeRedIssues(context),
  FILE_ISSUE: () => fileRedIssue(context),
});

const withDeadline =
  (state: SystemState, action: Action, deadline: number): Action =>
  async () => {
    const timer = new AbortController();
    const late = sleep(deadline, undefined, { signal: timer.signal, ref: false }).then(() => {
      throw new Error(`${state} took over ${deadline / 1000}s`);
    });
    late.catch(() => undefined);
    try {
      await Promise.race([action(), late]);
    } finally {
      timer.abort();
    }
  };

export const systemImplementor = (context: SystemContext): Implementor<SystemState, Action> => {
  const each = actions(context);
  const deadline = context.deadline ?? DEADLINE;
  return {
    GO: withDeadline('GO', each.GO, deadline),
    STOP: withDeadline('STOP', each.STOP, deadline),
    FILE_ISSUE: withDeadline('FILE_ISSUE', each.FILE_ISSUE, deadline),
  };
};
