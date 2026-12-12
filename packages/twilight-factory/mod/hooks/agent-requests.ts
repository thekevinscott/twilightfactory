import type { EngineInterface } from 'claude-code';

import { run, spawn as spawnProcess } from './home';
import { denied, FAILED, REFUSED_TOAST, spawnDenied } from './failure';
import { cliPath } from './format';
import { eachLine } from './notices';
import { clearStarting, markStarting, refreshAgents } from './pane';
import { claudePid, refusal } from './session';
import { workerType } from './worker';
import { clearAsking, dropPid, markAsking, markRefused, markWorking, parse } from './state-file';

// tf's START_AGENT and STOP_AGENT, printed by `tf run` (src/agent-requests.ts, #805). A scheduled agent has a name (#1125).
type Start = ({ kind: 'issue' | 'pr'; number: number } | { kind: 'agent'; name: string; model?: string }) & { dir: string; stateFile: string; seen?: string };

const targetOf = (request: Start) => (request.kind === 'agent' ? request.name : String(request.number));
const nameOf = (request: Start) => (request.kind === 'agent' ? `agent ${request.name}` : `${request.kind} #${request.number}`);

const START = /^agent: start (?<json>\{.*\})$/;
const STOP = /^agent: stop (?<json>\{.*\})$/;
const LIVE = new Set(['pending', 'running', 'waiting']);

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

async function spawn($: EngineInterface, cwd: string, request: Start, name: string) {
  const task = await prompt($, cwd, request);
  if (task === undefined) {
    return;
  }
  const target = request.kind === 'agent' ? name : `#${request.number}`;
  const worker = await workerType($);
  if (worker.error !== undefined) {
    $.ui.toast(`tf: no agent on ${target}: ${FAILED.unregistered}`, REFUSED_TOAST);
    await markRefused($, request.stateFile, 'unregistered', worker.error);
    return;
  }
  const model = request.kind === 'agent' ? request.model : undefined;
  const { deny, agentId } = await $.agent.spawn({ prompt: task, description: name, subagentType: worker.agent, cwd: request.dir, ...(model ? { model } : {}) });
  if (deny) {
    const kind = spawnDenied($, name, deny);
    $.ui.toast(`tf: no agent on ${target}: ${FAILED[kind]}`, REFUSED_TOAST);
    await markRefused($, request.stateFile, kind, deny);
  }
  return agentId;
}

// The task's read of GitHub can take seconds, so the row shows the agent from the ask on (#1334), and so does the
// browser's, from the state file (#2283). A started subagent's mark goes when its state file says working.
async function spawnShown($: EngineInterface, cwd: string, request: Start, name: string) {
  // The file first: once the row shows the agent, its state file already says so.
  await markAsking($, request.stateFile);
  await markStarting($, { id: `starting:${name}`, description: name, cwd: request.dir });
  let agentId: string | undefined;
  try {
    agentId = await spawn($, cwd, request, name);
    return agentId;
  } finally {
    if (!agentId) {
      await clearAsking($, request.stateFile);
    }
    await clearStarting($, name);
  }
}

// The worktree each started subagent's state file is in. One a start took over, such as the orchestrator's, works in
// the session's folder, not there (#1990).
const worktrees = new Map<string, string>();

// Names whose start is under way. A slow task read outlasts the loop's wait for `working`, and its next tick asks
// again before the first subagent is listed (#1854).
const starting = new Set<string>();

// A quick answer can end the subagent while start is still marking its state file working, and either side's file
// read can land before the other's write. Its end is recorded before any await, and start checks it after its own
// write, so one of the two always marks the file (#1991).
const ended = new Map<string, boolean>();
const begun = new Map<string, { cwd: string; description: string }>();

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
  begun.set(agentId, { cwd: request.dir, description: name });
  worktrees.set(agentId, request.dir);
  await markWorking($, stateFile, agentId, seen);
  // A live subagent's recorded end is an earlier turn's.
  const answered = running ? undefined : ended.get(agentId);
  ended.delete(agentId);
  if (answered !== undefined) {
    await dropPid($, agentId, request.dir, name, answered);
  }
  void watch($, agentId);
}

async function stop($: EngineInterface, name: string) {
  const agents = await live($, name);
  for (const agent of agents) {
    await $.tool.call({ tool: 'TaskStop', task_id: agent.id }).catch(() => undefined);
  }
  await refreshAgents($);
}

const TF_AGENT = /^(?:(?:issue|pr) #\d+|agent [\w.-]+)$/;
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
  const cwd = worktrees.get(agentId) ?? known?.cwd;
  if (cwd && known?.description) {
    await dropPid($, agentId, cwd, known.description, false, Number(await claudePid($)));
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
// starts it again. A subagent the engine no longer lists is found by its transcript. Whatever it left running from its
// worktree is stopped, so nothing it started outlives it.
export async function agentEnded($: EngineInterface, agentId: string, answered: boolean) {
  ended.set(agentId, answered);
  void refreshAgents($).catch(() => undefined);
  const agent = (await $.agent.list()).find(({ id }) => id === agentId) ?? heard.get(agentId) ?? begun.get(agentId);
  begun.delete(agentId);
  if (agent?.description && !TF_AGENT.test(agent.description)) {
    ended.delete(agentId);
  }
  const worktree = worktrees.get(agentId);
  const cwd = worktree ?? agent?.cwd;
  if (!(cwd && agent?.description && TF_AGENT.test(agent.description))) {
    return;
  }
  if (await dropPid($, agentId, cwd, agent.description, answered)) {
    ended.delete(agentId);
    // Only a worktree tf started it in: a taken-over subagent's folder may be the main checkout, where the loop runs (#3701).
    if (worktree) {
      await run($, ['node', cliPath($.plugin.root), 'stop-processes', worktree]).catch(() => undefined);
    }
  }
}
