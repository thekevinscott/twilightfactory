// What starts one of tf's agents in a folder: Pi's subagents, or a Claude Code session.
// Resolves with the run's id, where the host has one. `onDone` runs when the agent stops.
export type StartAgent = (name: string, cwd: string, task: string, onDone?: () => void) => Promise<string | undefined>;
