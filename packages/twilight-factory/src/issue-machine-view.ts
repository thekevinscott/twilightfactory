import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { IssueInput, IssueState } from 'twilight-issue-machine';
import { agentWorktree, issueBranch } from './agent-worktree.js';
import { ISSUE_STATE_FILE } from './implementors/issue.js';
import { Missing } from './missing.js';

// Keyed by state, so a state the machine gains fails the typecheck until it is listed here.
const STATES: Record<IssueState, true> = { WAIT: true, STOP_AGENT: true, CLEANUP: true, CLOSE: true, AGENT: true };

const agentPhase = async (cwd: string, number: number) => {
  const file = path.join(await agentWorktree(cwd, issueBranch(number)), ISSUE_STATE_FILE);
  return readFile(file, 'utf8').then(
    text => (JSON.parse(text) as { state?: string }).state,
    () => undefined,
  );
};

// One issue's machine for the review site's state diagram (#2535): its state, every state it could take, the inputs
// that decided it, and the agent it entered, by its state file.
export const issueMachineView = async (cwd: string, number: number, held: { state: IssueState | undefined; inputs: Partial<IssueInput> } | undefined) => {
  if (!held) {
    throw new Missing(`no machine for issue #${number}`);
  }
  const phase = await agentPhase(cwd, number);
  return {
    machine: 'issue',
    number,
    state: held.state,
    states: Object.keys(STATES),
    inputs: held.inputs,
    entered: phase === undefined ? [] : [{ machine: 'agent', name: `issue #${number}`, inputs: { state: phase } }],
  };
};
