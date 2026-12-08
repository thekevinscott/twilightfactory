import { readdir, readFile, readlink } from 'node:fs/promises';
import path from 'node:path';
import { processAlive } from './agent-requests.js';

export const inside = (dir: string, target: string) => target === dir || target.startsWith(`${dir}/`);

// Every process whose cwd is in the worktree: a shell, an agent, a test run.
// Linux only; elsewhere this throws.
export const processesIn = async (dir: string): Promise<number[]> => {
  const found: number[] = [];
  const entries = await readdir('/proc');
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) {
      continue;
    }
    try {
      if (inside(dir, await readlink(`/proc/${entry}/cwd`))) {
        found.push(Number(entry));
      }
    } catch {
      // Gone, or another user's.
    }
  }
  return found;
};

export const processIn = async (dir: string): Promise<number | undefined> => (await processesIn(dir))[0];

const AGENT_STATE_FILES = ['.state/pr/agent.json', '.state/agent/agent.json'];

// The agent machine's state file, which the mod keeps while its subagent runs (#906).
export const workingAgent = async (dir: string) => {
  for (const file of AGENT_STATE_FILES) {
    const state = await readFile(path.join(dir, file), 'utf8').then(
      text => JSON.parse(text) as { state?: string; pid?: number },
      () => undefined,
    );
    if (state?.state === 'working' && processAlive(state.pid)) {
      return file;
    }
  }
};
