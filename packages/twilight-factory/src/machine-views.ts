import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { AgentState } from 'twilight-agent-machine';
import type { IssueInput, IssueState } from 'twilight-issue-machine';
import type { PullRequestState } from 'twilight-pull-request-machine';
import { ISSUE_STATE_FILE } from './implementors/issue.js';
import { PULL_REQUEST_STATE_FILE } from './implementors/pull-request.js';
import { issueMachineView } from './issue-machine-view.js';
import { mermaidLines } from './machine-diagrams.js';
import { agentKey, heldMachine, pullRequestKey } from './machine-held.js';
import { Missing } from './missing.js';

const PACKAGES = { issue: 'twilight-issue-machine', 'pull-request': 'twilight-pull-request-machine', agent: 'twilight-agent-machine' } as const;

// Keyed by state, so a state a machine gains fails the typecheck until it is listed here.
const PULL_REQUEST_STATES: Record<PullRequestState, true> = {
  DISABLE_AUTOMERGE: true,
  SET_TO_AUTOMERGE: true,
  AGENT: true,
  STOP_AGENT: true,
  STUCK: true,
  WAIT: true,
};
const AGENT_STATES: Record<AgentState, true> = { CREATE_WORKTREE: true, START_AGENT: true, WAIT: true, COMMENT: true, DELIVER: true };

// The flowchart in the machine's README, which is its source of truth (#2705). None when the package came without it.
const diagramOf = async (kind: keyof typeof PACKAGES) => {
  const readme = fileURLToPath(new URL('../README.md', import.meta.resolve(PACKAGES[kind])));
  const lines = mermaidLines(await readFile(readme, 'utf8').catch(() => ''));
  return lines.length > 0 ? lines.join('\n') : undefined;
};

const held = (key: string, what: string) => {
  const found = heldMachine(key);
  if (!found) {
    throw new Missing(`no machine for ${what}`);
  }
  return found;
};

type IssueHeld = (number: number) => { state: IssueState | undefined; inputs: Partial<IssueInput> } | undefined;

// One machine for the review site's state diagrams: an issue's by default, or the pull request's or agent's the query
// names (#2535, #2705).
export const machineView = async (cwd: string, query: URLSearchParams, issueHeld: IssueHeld) => {
  const kind = query.get('kind') ?? 'issue';
  const number = Number(query.get('number'));
  if (kind === 'issue') {
    return { ...(await issueMachineView(cwd, number, issueHeld(number))), diagram: await diagramOf('issue') };
  }
  if (kind === 'pull-request') {
    const { state, inputs } = held(pullRequestKey(number), `pull request #${number}`);
    return { machine: kind, number, state, states: Object.keys(PULL_REQUEST_STATES), inputs, diagram: await diagramOf(kind) };
  }
  if (kind === 'agent') {
    const pull = query.get('of') === 'pull-request';
    const name = `${pull ? 'pr' : 'issue'} #${number}`;
    const { state, inputs } = held(agentKey(pull ? PULL_REQUEST_STATE_FILE : ISSUE_STATE_FILE, number), `agent ${name}`);
    return { machine: kind, name, number, state, states: Object.keys(AGENT_STATES), inputs, diagram: await diagramOf(kind) };
  }
  throw new Missing(`no ${kind} machine`);
};
