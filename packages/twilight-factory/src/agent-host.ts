// What starts one of tf's agents in a folder: Pi's subagents, or a Claude Code session.
// Resolves with the run's id, where the host has one. `onDone` runs when the agent stops.
export type StartAgent = (name: string, cwd: string, task: string, onDone?: () => void) => Promise<string | undefined>;

// One of tf's agents, whichever host starts it. `model` is Pi's name for it (`claude-bridge/<model>`).
export interface AgentDefinition {
  name: string;
  description: string;
  systemPrompt: string;
  model?: string;
}
