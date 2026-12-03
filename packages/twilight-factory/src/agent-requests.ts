import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

// START_AGENT's launch (packages/state-machines/agent/README.md). `seen` is the time of the target's latest change.
export type Launch = (dir: string, stateFile: string, seen: string | undefined) => Promise<void>;

// A subagent the Claude Code mod starts in `dir`, named `issue #N` or `pr #N`. The mod writes the state file.
export interface AgentRequest {
  name: string;
  dir: string;
  stateFile: string;
  prompt: string;
  seen?: string;
}

// START_AGENT and STOP_AGENT as requests the Claude Code mod carries out (#805).
export interface AgentRequests {
  start: (request: AgentRequest) => void;
  stop: (name: string) => void;
}

// `tf run` writes them to its journal, which the mod follows (mod/hooks/notices.ts).
export const journalRequests = (write: (line: string) => void): AgentRequests => ({
  start: request => write(`agent: start ${JSON.stringify(request)}\n`),
  stop: name => write(`agent: stop ${JSON.stringify({ name })}\n`),
});

const START_WAIT_MS = 10_000;
const POLL_MS = 100;

const read = (file: string) => readFile(file, "utf8").catch(() => "");

const working = (text: string) => {
  try {
    return (JSON.parse(text) as { state?: string }).state === "working";
  } catch {
    return false;
  }
};

// Resolves once the mod has written the state file as working, so the next tick can't ask twice. With no Claude Code
// session to answer, it gives up after `waitMs` and the next tick asks again.
export const requestAgent = (requests: AgentRequests, name: string, prompt: () => Promise<string>, waitMs = START_WAIT_MS): Launch =>
  async (dir, stateFile, seen) => {
    const before = await read(stateFile);
    requests.start({ name, dir, stateFile, prompt: await prompt(), ...(seen === undefined ? {} : { seen }) });
    for (let waited = 0; waited < waitMs; waited += POLL_MS) {
      const now = await read(stateFile);
      if (now !== before && working(now)) { return; }
      await sleep(POLL_MS);
    }
  };

// "Agent process alive?": the mod writes its Claude Code session's pid while the subagent runs, and drops it when the
// subagent ends without answering.
export const processAlive = (pid: number | undefined) => {
  if (pid === undefined) { return false; }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};
