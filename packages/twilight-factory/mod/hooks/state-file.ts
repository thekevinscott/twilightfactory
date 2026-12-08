import type { EngineInterface } from 'claude-code';
import type { Failure } from '../types';
import { claudePid } from './session';

export const parse = <T>(json: string | undefined): T | undefined => {
  try {
    return json === undefined ? undefined : JSON.parse(json);
  } catch {
    return undefined;
  }
};

export async function readState($: EngineInterface, file: string) {
  return parse<Record<string, unknown>>(await $.fs.read(file).catch(() => undefined)) ?? {};
}

export async function writeState($: EngineInterface, file: string, state: object) {
  await $.fs.write(file, `${JSON.stringify(state)}\n`);
}

export async function markWorking($: EngineInterface, stateFile: string, agentId: string, seen?: string) {
  // A new run has its own comment to post (#1463).
  const { refusal: _, finished: __, ...state } = await readState($, stateFile);
  await writeState($, stateFile, { ...state, state: 'working', pid: Number(await claudePid($)), agent: agentId, ...(seen === undefined ? {} : { seen }) });
}

// Why Claude Code refused the start, for `tf state --json`; the pane shows only the kind's label (#835, #1293). A worktree
// the mod made has no state file yet, so it gets tf's own first one, with `.state/` kept out of the agent's commits.
export async function markRefused($: EngineInterface, stateFile: string, kind: Failure, text: string) {
  const known = await $.fs.exists(stateFile);
  if (!known) {
    await $.fs.write(stateFile.replace(/[^/]+\/[^/]+$/, '.gitignore'), '*\n');
  }
  const state = known ? await readState($, stateFile) : { state: 'not-started', tries: 0 };
  await writeState($, stateFile, { ...state, refusal: { kind, text } });
}

// Each kind's state file, by the first word of its subagent's name.
const STATE_FOLDER: Record<string, string> = { issue: 'agent', pr: 'pr', agent: 'scheduled' };
const FOLDERS = Object.values(STATE_FOLDER);
// A subagent that ended before start marked its state file working, and whether it answered: a quick answer beats markWorking.
export const endedEarly = new Map<string, boolean>();

// A file that names another subagent belongs to a later start and is left alone; given `pid`, so is one that isn't
// working under it. A resumed subagent keeps its first name, so another kind's file it works for counts while working.
export async function dropPid($: EngineInterface, agentId: string, cwd: string, description: string, answered: boolean, pid?: number) {
  const own = STATE_FOLDER[description.split(' ')[0] ?? ''] ?? 'agent';
  let found = false;
  for (const folder of FOLDERS) {
    found = (await dropFrom($, `${cwd}/.state/${folder}/agent.json`, agentId, folder === own, answered, pid)) || found;
  }
  if (!found && pid === undefined) {
    endedEarly.set(agentId, answered);
  }
}

async function dropFrom($: EngineInterface, stateFile: string, agentId: string, own: boolean, answered: boolean, pid?: number) {
  const state = await readState($, stateFile);
  if (state.agent !== agentId) {
    return false;
  }
  if (!own && state.state !== 'working') {
    return false;
  }
  if (pid !== undefined && !(state.state === 'working' && state.pid === pid)) {
    return true;
  }
  const { pid: _pid, ...rest } = state;
  await writeState($, stateFile, answered ? { ...state, state: 'complete' } : rest);
  return true;
}
