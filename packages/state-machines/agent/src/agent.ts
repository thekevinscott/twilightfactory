import { machine } from "twilight-state-machine";

export type AgentState = "CREATE_WORKTREE" | "START_AGENT" | "WAIT" | "COMMENT" | "DELIVER";

export interface AgentStateFile {
  state: "not-started" | "working" | "complete";
  tries: number;
  pid?: number;
  seen?: string;
}

export interface AgentInput {
  stateFile: AgentStateFile | undefined;
  alive: boolean;
  // The other machine's agent in the same worktree is working with a live process.
  otherAgentWorking: boolean;
  labels: readonly string[];
  lastChange: string | undefined;
  hasCommits: boolean;
  delivered: boolean;
}

export type AgentInputs = { [K in keyof AgentInput]: AsyncIterable<AgentInput[K]> };

const changedSince = (lastChange: string | undefined, seen: string | undefined) =>
  lastChange !== undefined && (seen === undefined || Date.parse(lastChange) > Date.parse(seen));

export const agentState = (input: AgentInput): AgentState => {
  const { stateFile } = input;
  if (stateFile === undefined) { return "CREATE_WORKTREE"; }
  if (input.otherAgentWorking) { return "WAIT"; }
  if (stateFile.state === "not-started") { return "START_AGENT"; }
  if (stateFile.state === "working") { return input.alive ? "WAIT" : "START_AGENT"; }
  if (changedSince(input.lastChange, stateFile.seen)) { return "START_AGENT"; }
  if (!input.hasCommits) { return input.labels.includes("complete") ? "WAIT" : "COMMENT"; }
  return input.delivered ? "WAIT" : "DELIVER";
};

export const agentMachine = (inputs: AgentInputs): AsyncGenerator<AgentState, void, undefined> => machine(inputs, agentState);
