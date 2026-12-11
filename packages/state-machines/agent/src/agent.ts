import { machine } from 'twilight-state-machine';

export type AgentState = 'CREATE_WORKTREE' | 'START_AGENT' | 'WAIT' | 'COMMENT' | 'DELIVER';

export interface AgentStateFile {
  state: 'not-started' | 'working' | 'complete';
  tries: number;
  pid?: number;
  seen?: string;
  // tf posted the run's comment, or gave up on delivering its commits.
  finished?: boolean;
}

export interface AgentInput {
  stateFile: AgentStateFile | undefined;
  alive: boolean;
  lastChange: string | undefined;
  hasCommits: boolean;
  delivered: boolean;
  // A change on the target starts the agent again before its commits are delivered: an issue's (#2012).
  restartBeforeDelivery?: boolean;
}

export type AgentInputs = { [K in keyof AgentInput]: AsyncIterable<AgentInput[K]> };

const changedSince = (lastChange: string | undefined, seen: string | undefined) =>
  lastChange !== undefined && (seen === undefined || Date.parse(lastChange) > Date.parse(seen));

export const agentState = (input: AgentInput): AgentState => {
  const { stateFile } = input;
  if (stateFile === undefined) {
    return 'CREATE_WORKTREE';
  }
  if (stateFile.state === 'not-started') {
    return 'START_AGENT';
  }
  if (stateFile.state === 'working') {
    return input.alive ? 'WAIT' : 'START_AGENT';
  }
  const changed = changedSince(input.lastChange, stateFile.seen);
  if (changed && input.restartBeforeDelivery) {
    return 'START_AGENT';
  }
  if (input.hasCommits && !input.delivered) {
    return 'DELIVER';
  }
  if (changed) {
    return 'START_AGENT';
  }
  if (!input.hasCommits) {
    return stateFile.finished ? 'WAIT' : 'COMMENT';
  }
  return 'WAIT';
};

export const agentMachine = (inputs: AgentInputs): AsyncGenerator<AgentState, void, undefined> => machine(inputs, agentState);
