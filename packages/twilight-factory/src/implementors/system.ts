import { setTimeout as sleep } from 'node:timers/promises';
import type { Implementor } from 'twilight-state-machine';
import * as gh from 'twilight-gh';
import type { SystemState } from 'twilight-system-machine';
import type { commitStatuses } from '../commit-statuses.js';
import { failedJobsSection } from '../failed-jobs.js';
import type { Action, GitHub } from './action.js';

export interface SystemContext {
  // The checkout, whose store holds the job logs and annotations the fixer's issue quotes (#3393, #3394).
  cwd: string;
  github: GitHub;
  // Dispatches tests.yml, as the GitHub App when one is set up.
  dispatcher: GitHub;
  repo: string;
  head: string;
  lastRun: gh.Run | null;
  // The newest completed run on main, when it failed: FIX files its fixer's issue (#2464).
  failed?: gh.Run | null;
  // Why a GO sent no dispatch (#1486).
  skipped?: (reason: string) => void;
  // Resolves once main's run input lists a run newer than lastRun, so the loop's rerun right after a GO sees it (#1887).
  listed?: () => Promise<void>;
  // tf's store of main's commit statuses, where the GO and the fixer read tf's marks (#3396).
  statuses: ReturnType<typeof commitStatuses>;
  // Milliseconds an action may take before it fails, so a request that never answers can't hold the machine (#1680).
  deadline?: number;
}

const DEADLINE = 120_000;

// The fixer's issue names the full commit, which its agent's worktree starts from (#2464).
const fixerTitle = (run: gh.Run) => `main fails at ${run.headSha.slice(0, 7)}`;

// GitHub's issue lists lag a new issue by seconds, so the open list and the commit's mark in tf's store are read again right before filing.
const fileFixer = async ({ cwd, github, repo, failed: run, statuses }: SystemContext) => {
  if (!run) {
    return;
  }
  const open = await gh.openRedIssueBodies(github, repo);
  if (open.length > 0 || (await statuses.fixerFiled(run.headSha).catch(() => false))) {
    return;
  }
  const failedJobs = await failedJobsSection(cwd, github, repo, run.id);
  const body = [`${gh.WORKFLOW} run ${run.id} on main failed at ${run.headSha}: ${run.url}`, `Conclusion: ${run.conclusion}`, ...failedJobs].join('\n\n');
  const issue = await gh.createIssue(github, repo, { title: fixerTitle(run), body, labels: [gh.RED_LABEL, 'claim'] });
  await gh
    .markRedIssue(github, repo, run.headSha, run.id, issue)
    .then(status => statuses.put(run.headSha, [status]))
    .catch(() => undefined);
};

const actions = (context: SystemContext): Implementor<SystemState, Action> => ({
  GO: async () => {
    const earlier = await gh.dispatchOnce(context.github, context.dispatcher, context.repo, context.head, 'plain', context.statuses);
    if (earlier) {
      context.skipped?.(`${gh.WORKFLOW} was dispatched on ${context.head.slice(0, 7)} at ${earlier.toISOString()}; waiting for GitHub to list its run`);
      return;
    }
    await context.listed?.();
  },
  STOP: async () => undefined,
  FIX: () => fileFixer(context),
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
    FIX: withDeadline('FIX', each.FIX, deadline),
  };
};
