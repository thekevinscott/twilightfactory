import type { EngineInterface } from 'claude-code';

import { run, spawn as spawnProcess } from './home';
import { denied, FAILED, REFUSED_TOAST, spawnDenied } from './failure';
import type { Failure } from '../types';
import { cliPath } from './format';
import { eachLine } from './notices';
import { clearStarting, markStarting, refreshAgents } from './pane';
import { claudePid, refusal } from './session';
import { workerType } from './worker';

// tf's START_AGENT and STOP_AGENT, printed by `tf run` (src/agent-requests.ts, #805). A scheduled agent has a name (#1125).
type Start = ({ kind: 'issue' | 'pr'; number: number; resume?: true } | { kind: 'agent'; name: string }) & { dir: string; stateFile: string; seen?: string };

const targetOf = (request: Start) => (request.kind === 'agent' ? request.name : String(request.number));
const nameOf = (request: Start) => (request.kind === 'agent' ? `agent ${request.name}` : `${request.kind} #${request.number}`);

const START = /^agent: start (?<json>\{.*\})$/;
const STOP = /^agent: stop (?<json>\{.*\})$/;
const LIVE = new Set(['pending', 'running', 'waiting']);

const parse = <T>(json: string | undefined): T | undefined => {
  try {
    return json === undefined ? undefined : JSON.parse(json);
  } catch {
    return undefined;
  }
};

async function readState($: EngineInterface, file: string) {
  return parse<Record<string, unknown>>(await $.fs.read(file).catch(() => undefined)) ?? {};
}

async function writeState($: EngineInterface, file: string, state: object) {
  await $.fs.write(file, `${JSON.stringify(state)}\n`);
}

async function live($: EngineInterface, name: string) {
  return (await $.agent.list()).filter(agent => agent.kind === 'local_agent' && agent.description === name && LIVE.has(agent.status));
}

// The state file names the subagent and this session's pid, which tf reads as "agent process alive?". The pid goes
// when the subagent ends, or once its transcript has been quiet for TF_HUNG_MS (watch).
// The request carries no prompt (#817); with none to fetch, no subagent starts and tf asks again on a later tick.
async function prompt($: EngineInterface, cwd: string, request: Start) {
  const { exitCode, stdout } = await run($, ['node', cliPath($.plugin.root), 'prompt', request.kind, targetOf(request)], { cwd });
  return exitCode === 0 && stdout ? stdout : undefined;
}

// The agent last started in the worktree: its own kind's, or the issue's, whose fixer a run-ci PR's run goes back to.
async function previousAgent($: EngineInterface, request: Start) {
  for (const file of [request.stateFile, `${request.dir}/.state/agent/agent.json`]) {
    const { agent } = await readState($, file);
    if (typeof agent === 'string') {
      return agent;
    }
  }
}

// A message to a subagent that ended resumes it with its context (#1687). One this session can't reach, such as a
// previous session's, isn't delivered, and a fresh one starts instead.
async function resume($: EngineInterface, request: Start, task: string) {
  if (!('resume' in request && request.resume)) {
    return;
  }
  const agentId = await previousAgent($, request);
  if (agentId === undefined) {
    return;
  }
  const text = `tf started you again on this task. Carry on from what you know; here is its current state:\n\n${task}`;
  const { isDelivered } = await $.session.send({ to: { agentId }, text }).catch(() => ({ isDelivered: false }));
  return isDelivered ? agentId : undefined;
}

async function spawn($: EngineInterface, cwd: string, request: Start, name: string) {
  const task = await prompt($, cwd, request);
  if (task === undefined) {
    return;
  }
  const resumed = await resume($, request, task);
  if (resumed !== undefined) {
    return resumed;
  }
  const target = request.kind === 'agent' ? name : `#${request.number}`;
  const worker = await workerType($);
  if (worker.error !== undefined) {
    $.ui.toast(`tf: no agent on ${target}: ${FAILED.unregistered}`, REFUSED_TOAST);
    await markRefused($, request.stateFile, 'unregistered', worker.error);
    return;
  }
  const { deny, agentId } = await $.agent.spawn({ prompt: task, description: name, subagentType: worker.agent, cwd: request.dir });
  if (deny) {
    const kind = spawnDenied($, name, deny);
    $.ui.toast(`tf: no agent on ${target}: ${FAILED[kind]}`, REFUSED_TOAST);
    await markRefused($, request.stateFile, kind, deny);
  }
  return agentId;
}

// The task's read of GitHub can take seconds, so the row shows the agent from the ask on (#1334).
async function spawnShown($: EngineInterface, cwd: string, request: Start, name: string) {
  await markStarting($, { id: `starting:${name}`, description: name, cwd: request.dir });
  try {
    return await spawn($, cwd, request, name);
  } finally {
    await clearStarting($, name);
  }
}

// Names whose start is under way. A slow task read outlasts the loop's wait for `working`, and its next tick asks
// again before the first subagent is listed (#1854).
const starting = new Set<string>();

async function start($: EngineInterface, cwd: string, request: Start) {
  const name = nameOf(request);
  if (starting.has(name)) {
    return;
  }
  starting.add(name);
  try {
    await startOnce($, cwd, request, name);
  } finally {
    starting.delete(name);
  }
}

async function startOnce($: EngineInterface, cwd: string, request: Start, name: string) {
  const { stateFile, seen } = request;
  if (await refusal($, cwd, 'agent')) {
    return;
  }
  const [running] = await live($, name);
  const agentId = running?.id ?? (await spawnShown($, cwd, request, name));
  if (!agentId) {
    return;
  }
  await markWorking($, stateFile, agentId, seen);
  const answered = endedEarly.get(agentId);
  endedEarly.delete(agentId);
  if (answered !== undefined) {
    await dropPid($, agentId, request.dir, name, answered);
  }
  void watch($, agentId);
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

async function stop($: EngineInterface, name: string) {
  const agents = await live($, name);
  for (const agent of agents) {
    await $.tool.call({ tool: 'TaskStop', task_id: agent.id }).catch(() => undefined);
  }
  await refreshAgents($);
}

const TF_AGENT = /^(?:(?:issue|pr) #\d+|agent [\w.-]+)$/;
// Each kind's state file, by the first word of its subagent's name.
const STATE_FOLDER: Record<string, string> = { issue: 'agent', pr: 'pr', agent: 'scheduled' };
const FOLDERS = Object.values(STATE_FOLDER);
const HUNG_MS = 20 * 60_000;

// What `tf transcripts` last printed for each subagent: when its transcript was last written, and where it works.
interface Heard {
  agent: string;
  at: number;
  cwd: string | null;
  description: string | null;
}
const heard = new Map<string, Heard>();
const watched = new Set<string>();
// A subagent that ended before start marked its state file working, and whether it answered: a quick answer beats markWorking.
const endedEarly = new Map<string, boolean>();
const asked = new Set<string>();

// Liveness is the subagent's own transcript, which Claude Code writes on every request, answer and tool result. One
// quiet for 3/4 of TF_HUNG_MS (15 of 20 minutes) is asked whether it is still working; one still quiet at TF_HUNG_MS
// is stopped, and its state file loses its pid, so the agent machine starts it again (#609, #1060). A foreground Bash
// call is capped at 10 minutes and a message is read only once the call returns, so a working agent has answered
// well before either mark.
export async function followTranscripts($: EngineInterface) {
  const project = (await $.session.info()).transcriptPath.replace(/\/[^/]+$/, '');
  await run($, ['mkdir', '-p', project]);
  const follower = spawnProcess($, { argv: ['node', cliPath($.plugin.root), 'transcripts', project] });
  await eachLine(follower, line => {
    const row = parse<Heard>(line);
    if (!(row?.description && TF_AGENT.test(row.description))) {
      return;
    }
    heard.set(row.agent, row);
    void watch($, row.agent);
  });
}

// A declaration, not an arrow: the mod's loader follows $ past a call only into a function declaration.
async function hungMsOf($: EngineInterface) {
  return Number(await $.env.get('TF_HUNG_MS')) || HUNG_MS;
}

// How long to sleep before looking again, after asking a quiet subagent; undefined once it is silent.
async function step($: EngineInterface, agentId: string, hungMs: number) {
  const agent = (await $.agent.list()).find(({ id }) => id === agentId);
  const last = Math.max(heard.get(agentId)?.at ?? 0, agent?.lastRequest?.at ?? 0, agent?.startTime ?? 0);
  const quiet = (await $.clock.now()) - last;
  const askMs = Math.round((hungMs * 3) / 4);
  if (quiet < askMs) {
    return askMs - quiet;
  }
  const running = agent?.kind === 'local_agent' && LIVE.has(agent.status);
  if (quiet >= hungMs) {
    await silent($, agentId, running ? agent.description : undefined, hungMs);
    return;
  }
  if (running) {
    await ask($, agentId, agent.description, last);
  }
  return hungMs - quiet;
}

// One timer per subagent, woken only at the marks, never on a schedule.
async function watch($: EngineInterface, agentId: string) {
  if (watched.has(agentId)) {
    return;
  }
  watched.add(agentId);
  try {
    const hungMs = await hungMsOf($);
    let wait = await step($, agentId, hungMs);
    while (wait !== undefined) {
      await $.clock.sleep(wait);
      wait = await step($, agentId, hungMs);
    }
  } finally {
    watched.delete(agentId);
  }
}

// Only a live subagent: a message to one that ended would resume it.
async function ask($: EngineInterface, agentId: string, description: string, last: number) {
  const key = `${agentId}@${last}`;
  if (asked.has(key)) {
    return;
  }
  asked.add(key);
  const { isDelivered } = await $.session.send({
    to: { agentId },
    text: 'tf has heard nothing from you for a while. Reply with one line on what you are doing, then carry on. With no reply, tf stops you and starts the agent again.',
  });
  if (isDelivered) {
    $.ui.toast(`tf: pinged the agent on ${description}`);
  }
}

// `running` names a subagent still live here, which is stopped first.
async function silent($: EngineInterface, agentId: string, running: string | undefined, hungMs: number) {
  const known = heard.get(agentId);
  if (running !== undefined) {
    const { deny } = await $.tool.call({ tool: 'TaskStop', task_id: agentId });
    $.ui.toast(
      deny
        ? `tf: couldn't stop the idle agent on ${running}: ${FAILED[denied($, running, deny)]}`
        : `tf: stopped the agent on ${running}: idle for ${Math.round(hungMs / 60_000)} min`,
    );
  }
  // Another session's subagent may share this project's transcripts; its state file holds that session's pid.
  if (known?.cwd && known.description) {
    await dropPid($, agentId, known.cwd, known.description, false, Number(await claudePid($)));
  }
}

// Carries out an `agent:` line from tf's journal; any other line is not one.
export function agentRequest($: EngineInterface, cwd: string, line: string) {
  const started = parse<Start>(START.exec(line)?.groups?.json);
  if (started) {
    return start($, cwd, started).catch(() => undefined);
  }
  const stopped = parse<{ name: string }>(STOP.exec(line)?.groups?.json);
  if (stopped) {
    return stop($, stopped.name).catch(() => undefined);
  }
}

// When a tf-worker ends, its state file says complete if it answered. Otherwise it stays working with no pid, so tf
// starts it again. A subagent the engine no longer lists is found by its transcript.
export async function agentEnded($: EngineInterface, agentId: string, answered: boolean) {
  void refreshAgents($).catch(() => undefined);
  const agent = (await $.agent.list()).find(({ id }) => id === agentId) ?? heard.get(agentId);
  if (!(agent?.cwd && agent.description && TF_AGENT.test(agent.description))) {
    return;
  }
  await dropPid($, agentId, agent.cwd, agent.description, answered);
}

// A file that names another subagent belongs to a later start and is left alone; given `pid`, so is one that isn't
// working under it. A resumed subagent keeps its first name, so another kind's file it works for counts while working.
async function dropPid($: EngineInterface, agentId: string, cwd: string, description: string, answered: boolean, pid?: number) {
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
