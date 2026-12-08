import { machine } from "twilight-state-machine";

export type AgentState = "CREATE_WORKTREE" | "START_AGENT" | "WAIT" | "COMMENT" | "DELIVER";

export interface AgentStateFile {
  state: "not-started" | "working" | "complete";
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
  // The target is the issue of a failing main, and no agent has worked on it for a few minutes (#1681).
  stalled: boolean;
}

export type AgentInputs = { [K in keyof AgentInput]: AsyncIterable<AgentInput[K]> };

const changedSince = (lastChange: string | undefined, seen: string | undefined) =>
  lastChange !== undefined && (seen === undefined || Date.parse(lastChange) > Date.parse(seen));

export const agentState = (input: AgentInput): AgentState => {
  const { stateFile } = input;
  if (stateFile === undefined) { return "CREATE_WORKTREE"; }
  if (stateFile.state === "not-started") { return "START_AGENT"; }
  if (stateFile.state === "working") { return input.alive ? "WAIT" : "START_AGENT"; }
  if (input.hasCommits && !input.delivered) { return "DELIVER"; }
  if (changedSince(input.lastChange, stateFile.seen)) { return "START_AGENT"; }
  if (!(input.hasCommits || stateFile.finished)) { return "COMMENT"; }
  return input.stalled ? "START_AGENT" : "WAIT";
};

export const agentMachine = (inputs: AgentInputs): AsyncGenerator<AgentState, void, undefined> => machine(inputs, agentState);
