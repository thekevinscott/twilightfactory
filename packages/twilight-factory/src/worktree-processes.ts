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

// This process and the ones that started it, which stopping a worktree's processes must leave alone.
const ancestors = async () => {
  const found = new Set<number>();
  let { pid } = process;
  while (pid > 1 && !found.has(pid)) {
    found.add(pid);
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');
    pid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
  }
  return found;
};

// Every process running in the worktree or started from a file in it, such as a loop an agent ran from its build
// while in /tmp (#3701). Linux only; elsewhere this throws.
export const processesFrom = async (dir: string): Promise<number[]> => {
  const own = await ancestors();
  const pids = (await readdir('/proc')).map(Number).filter(pid => Number.isInteger(pid) && !own.has(pid));
  const found: number[] = [];
  for (const pid of pids) {
    const cwd = await readlink(`/proc/${pid}/cwd`).catch(() => '');
    const argv = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '');
    if ((cwd && inside(dir, cwd)) || argv.split('\0').some(arg => inside(dir, arg))) {
      found.push(pid);
    }
  }
  return found;
};

export const stopFrom = async (dir: string) => {
  const pids = await processesFrom(dir);
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // Already gone, or another user's.
    }
  }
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
