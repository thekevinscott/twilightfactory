import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as gh from 'twilight-gh';
import type { DispatchInput, ScheduledState, ScheduledStateFile } from 'twilight-scheduled-machine';
import { ensureWorktree } from './agent-worktree.js';
import type { ScheduledAgent, ScheduledContext } from './scheduled-agents.js';

// An agent tf dispatches a workflow for, in place of a cron (#2643).

const DAY_MS = 24 * 60 * 60_000;

// agent.json's `dispatch`, as dirsql's JSON; GitHub takes workflow inputs as strings.
export const dispatchInputs = (json: unknown) =>
  typeof json === 'string'
    ? Object.fromEntries(Object.entries(JSON.parse(json) as Record<string, unknown>).map(([key, value]) => [key, String(value)]))
    : undefined;

// Dispatches the workflow, then notes when and its newest run before, so the run it starts is the next one the agent reads.
const dispatchRun = async (
  { github, repo, cwd }: ScheduledContext,
  agent: ScheduledAgent,
  { dir, branch, file }: { dir: string; branch: string; file: string },
  state: ScheduledStateFile | undefined,
  input: DispatchInput,
  now: number,
) => {
  await gh.dispatchWorkflow(github, repo, agent.workflow ?? gh.WORKFLOW, agent.dispatch ?? {});
  await ensureWorktree(cwd, dir, branch, 'main');
  await mkdir(path.join(dir, path.dirname(file)), { recursive: true });
  await writeFile(path.join(dir, '.state', '.gitignore'), '*\n');
  const next = { state: 'complete', tries: 0, ...state, due: new Date(now).toISOString(), run: input.latest?.id ?? 0 };
  await writeFile(path.join(dir, file), `${JSON.stringify(next)}\n`);
};

// DISPATCH, the scheduled machine's action on the workflow it dispatches.
export const dispatchAction = async (
  context: ScheduledContext,
  agent: ScheduledAgent,
  state: ScheduledState,
  paths: { dir: string; branch: string; file: string },
  stateFile: ScheduledStateFile | undefined,
  input: DispatchInput,
  now: number,
) => {
  if (state === 'DISPATCH') {
    await dispatchRun(context, agent, paths, stateFile, input, now);
  }
};

// The machine's inputs from gh's watch of the runs, skipped while the agent can't start a run: inactive, with nothing
// asked for or dispatched.
export const dispatchInput = async (
  { first }: ScheduledContext,
  agent: ScheduledAgent,
  state: ScheduledStateFile | undefined,
  now: number,
): Promise<DispatchInput> => {
  const requested = state !== undefined && state.due === undefined;
  const recent = state?.due !== undefined && state.run !== undefined && now - Date.parse(state.due) < DAY_MS;
  if (!(agent.active !== false || requested || recent)) {
    return { latest: undefined, read: state?.run, lastCi: undefined };
  }
  const [runs, ci] = await Promise.all([first('runs.newest'), first('runs.ci')]);
  const newest = runs[agent.workflow ?? gh.WORKFLOW];
  const latest = newest && {
    id: newest.id,
    completed: newest.status === 'completed',
    createdAt: Date.parse(newest.createdAt),
  };
  return { latest, read: state?.run, lastCi: ci.going ? now : (ci.last ?? undefined) };
};
