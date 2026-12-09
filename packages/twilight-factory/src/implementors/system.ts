import { setTimeout as sleep } from 'node:timers/promises';
import type { Implementor } from 'twilight-state-machine';
import * as gh from 'twilight-gh';
import type { SystemState } from 'twilight-system-machine';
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

const actions = (context: SystemContext): Implementor<SystemState, Action> => ({
  GO: async () => {
    const earlier = await gh.dispatchOnce(context.github, context.dispatcher, context.repo, context.head, 'plain');
    if (earlier) {
      context.skipped?.(`${gh.WORKFLOW} was dispatched on ${context.head.slice(0, 7)} at ${earlier.toISOString()}; waiting for GitHub to list its run`);
      return;
    }
    await context.listed?.();
  },
  STOP: async () => undefined,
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
  };
};
