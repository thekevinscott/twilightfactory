import { unwatchFile, watchFile } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type * as gh from 'twilight-gh';
import { processAlive } from './agent-requests.js';
import { agentWorktree } from './agent-worktree.js';
import { ran } from './entity.js';
import { PULL_REQUEST_STATE_FILE } from './implementors/pull-request.js';

// A failed train's culprit's agent, named as the mod names it, and how it is doing (#2870).
export interface SystemAgent {
  name: string;
  status: 'not started' | 'working' | 'pushing a fix' | 'answered' | 'pushed a fix';
}

// From the agent machine's state file in the pull request's worktree. Its push deletes the file and moves the head
// off the train, which the caller sees.
// No machine runs when the mod starts or ends an agent, so the system stream reads again when its state file changes.
const watched = new Set<string>();
const AGENT_WATCH_MS = 1000;

const watchAgent = (file: string) => {
  if (!watched.has(file)) {
    watched.add(file);
    watchFile(file, { interval: AGENT_WATCH_MS, persistent: false }, ran);
  }
};

export const unwatchAgentsBut = (kept: Set<string>) => {
  for (const file of watched) {
    if (!kept.has(file)) {
      watched.delete(file);
      unwatchFile(file, ran);
    }
  }
};

const agentStatus = async (cwd: string, branch: string, read: Set<string>): Promise<SystemAgent['status']> => {
  const file = path.join(await agentWorktree(cwd, branch), PULL_REQUEST_STATE_FILE);
  read.add(file);
  watchAgent(file);
  const state = await readFile(file, 'utf8').then(
    text => JSON.parse(text) as { state?: string; pid?: number; finished?: boolean },
    () => undefined,
  );
  if (state?.state === 'working' && processAlive(state.pid)) {
    return 'working';
  }
  if (state?.state === 'complete') {
    return state.finished ? 'answered' : 'pushing a fix';
  }
  return 'not started';
};

// A fix train's body lists the pull requests its build merged (#2721), so a culprit that pushed is still known.
const builtMembers = (body: string | undefined) => [...(body ?? '').matchAll(/^- #(?<number>\d+)\s*$/gm)].map(({ groups }) => Number(groups?.number));

const culpritAgent = async (
  cwd: string,
  read: Set<string>,
  members: number[],
  body: string | undefined,
  pulls: gh.OpenPull[],
): Promise<SystemAgent | undefined> => {
  const [only, ...others] = members;
  if (only !== undefined && others.length === 0) {
    const pull = pulls.find(({ number }) => number === only);
    return pull && { name: `pr #${only}`, status: await agentStatus(cwd, pull.head, read) };
  }
  const named = builtMembers(body);
  const [held] = named;
  if (members.length === 0 && named.length === 1 && pulls.some(({ number }) => number === held)) {
    return { name: `pr #${held}`, status: 'pushed a fix' };
  }
};

// Only a failed train's card names an agent.
export const laneAgent = async (failed: boolean, ...args: Parameters<typeof culpritAgent>): Promise<{ agent?: SystemAgent }> => {
  const agent = failed ? await culpritAgent(...args) : undefined;
  return agent ? { agent } : {};
};
