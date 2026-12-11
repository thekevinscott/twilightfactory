import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as gh from 'twilight-gh';
import type { ScheduledStateFile } from 'twilight-scheduled-machine';
import { agentWorktree, scheduledBranch } from './agent-worktree.js';
import { SCHEDULED_STATE_FILE, scheduledAgents } from './scheduled-agents.js';

// GitHub Actions has no run priority, so tf is the priority layer (#2816). On each runs event, a low-priority run with a
// normal run waiting for a runner behind it is cancelled and its workflow dispatched again, to the back of the queue.
// Kevin chose to decide this on GitHub's events, outside any state machine.

// The agent that dispatches the workflow notes the cancelled run as read, so it waits for the run dispatched again.
const requeue = async (github: ReturnType<typeof gh.client>, repo: string, cwd: string, { id, workflow }: gh.LowPriorityRun) => {
  await gh.cancelRun(github, repo, id);
  const agent = (await scheduledAgents(cwd)).find(each => each.dispatch && (each.workflow ?? gh.WORKFLOW) === workflow);
  await gh.dispatchWorkflow(github, repo, workflow, agent?.dispatch ?? {});
  if (!agent) {
    return;
  }
  const file = path.join(await agentWorktree(cwd, scheduledBranch(agent.name)), SCHEDULED_STATE_FILE);
  const state = await readFile(file, 'utf8').then(
    text => JSON.parse(text) as ScheduledStateFile,
    () => undefined,
  );
  if (state) {
    await writeFile(file, `${JSON.stringify({ ...state, run: id })}\n`);
  }
};

export const yieldRuns = (events: Pick<gh.GH, 'on'>, github: ReturnType<typeof gh.client>, repo: string, cwd: string, onError: (error: unknown) => void) => {
  let queue = Promise.resolve();
  return events.on('runs.yield', ({ data }) => {
    for (const run of data) {
      queue = queue.then(() => requeue(github, repo, cwd, run)).catch(onError);
    }
  });
};
