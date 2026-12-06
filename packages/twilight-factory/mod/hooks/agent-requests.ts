import type { EngineInterface } from 'claude-code'

import { run } from './home'
import { denied, FAILED } from './failure'
import { cliPath } from './format'
import { claudePid, refusal } from './session'

// tf's START_AGENT and STOP_AGENT, printed by `tf run` (src/agent-requests.ts, #805).
interface Start { kind: 'issue' | 'pr'; number: number; dir: string; stateFile: string; seen?: string }

const START = /^agent: start (?<json>\{.*\})$/
const STOP = /^agent: stop (?<json>\{.*\})$/
const LIVE = new Set(['pending', 'running', 'waiting'])

const parse = <T>(json: string | undefined): T | undefined => {
  try {
    return json === undefined ? undefined : JSON.parse(json)
  } catch {
    return undefined
  }
}

async function readState($: EngineInterface, file: string) {
  return parse<Record<string, unknown>>(await $.fs.read(file).catch(() => undefined)) ?? {}
}

async function writeState($: EngineInterface, file: string, state: object) {
  await $.fs.write(file, `${JSON.stringify(state)}\n`)
}

async function live($: EngineInterface, name: string) {
  return (await $.agent.list()).filter(agent => agent.kind === 'local_agent' && agent.description === name && LIVE.has(agent.status))
}

// The state file names the subagent and this session's pid, which tf reads as "agent process alive?". The pid stays
// only while that subagent runs here (dropGone).
// The request carries no prompt (#817); with none to fetch, no subagent starts and tf asks again on a later tick.
async function prompt($: EngineInterface, cwd: string, { kind, number }: Start) {
  const { exitCode, stdout } = await run($, ['node', cliPath($.plugin.root), 'prompt', kind, String(number)], { cwd })
  return exitCode === 0 && stdout ? stdout : undefined
}

async function spawn($: EngineInterface, cwd: string, request: Start, name: string) {
  const task = await prompt($, cwd, request)
  return task === undefined ? undefined : (await $.agent.spawn({ prompt: task, description: name, subagentType: 'tf-worker', cwd: request.dir })).agentId
}

async function start($: EngineInterface, cwd: string, request: Start) {
  const { kind, number, stateFile, seen } = request
  const name = `${kind} #${number}`
  if (await refusal($, cwd, 'agent')) { return }
  const [running] = await live($, name)
  const agentId = running?.id ?? (await spawn($, cwd, request, name))
  if (!agentId) { return }
  const state = await readState($, stateFile)
  await writeState($, stateFile, { ...state, state: 'working', pid: Number(await claudePid($)), agent: agentId, ...(seen === undefined ? {} : { seen }) })
}

async function stop($: EngineInterface, name: string) {
  const agents = await live($, name)
  for (const agent of agents) {
    await $.tool.call({ tool: 'TaskStop', task_id: agent.id }).catch(() => undefined)
  }
}

const TF_AGENT = /^(?:issue|pr) #\d+$/
const HUNG_MS = 20 * 60_000

// A subagent with no model request for this long is taken for dead or stuck, as tf takes an agent whose worktree
// changed nothing (TF_HUNG_MS, src/agent-worktree.ts). Stopping it leaves its state file working with no pid, so the
// agent machine starts it again (#609).
export async function stopIdle($: EngineInterface) {
  const hungMs = Number(await $.env.get('TF_HUNG_MS')) || HUNG_MS
  const now = await $.clock.now()
  const agents = await $.agent.list()
  for (const { id, kind, description, status, startTime, lastRequest } of agents) {
    if (!(kind === 'local_agent' && TF_AGENT.test(description) && LIVE.has(status))) { continue }
    if (now - (lastRequest?.at ?? startTime) < hungMs) { continue }
    const { deny } = await $.tool.call({ tool: 'TaskStop', task_id: id })
    $.ui.toast(deny ? `tf: couldn't stop the idle agent on ${description}: ${FAILED[denied($, description, deny)]}` : `tf: stopped the agent on ${description}: idle for ${Math.round(hungMs / 60_000)} min`)
  }
}

// Carries out an `agent:` line from tf's journal; any other line is not one.
export function agentRequest($: EngineInterface, cwd: string, line: string) {
  const started = parse<Start>(START.exec(line)?.groups?.json)
  if (started) { return start($, cwd, started).catch(() => undefined) }
  const stopped = parse<{ name: string }>(STOP.exec(line)?.groups?.json)
  if (stopped) { return stop($, stopped.name).catch(() => undefined) }
}

// When a tf-worker ends, its state file says complete if it answered. Otherwise it stays working with no pid, so tf
// starts it again. A file that names another subagent belongs to a later start and is left alone.
export async function agentEnded($: EngineInterface, agentId: string, answered: boolean) {
  const agent = (await $.agent.list()).find(({ id }) => id === agentId)
  if (!(agent && TF_AGENT.test(agent.description))) { return }
  const stateFile = `${agent.cwd}/.state/${agent.description.startsWith('pr ') ? 'pr' : 'agent'}/agent.json`
  const state = await readState($, stateFile)
  if (state.agent !== agentId) { return }
  const { pid: _pid, ...rest } = state
  await writeState($, stateFile, answered ? { ...state, state: 'complete' } : rest)
}

// A working state file loses this session's pid once the subagent it names is no longer live here, so "agent process
// alive?" follows the subagent even when its end never reached agentEnded (#1056). Each file is read before the
// agents are listed, so a start that writes it in between is listed too.
export async function dropGone($: EngineInterface, cwd: string) {
  const pid = Number(await claudePid($))
  const { stdout } = await run($, ['git', 'worktree', 'list', '--porcelain'], { cwd })
  const files = stdout.split('\n').filter(line => line.startsWith('worktree ')).flatMap(line => ['agent', 'pr'].map(kind => `${line.slice('worktree '.length)}/.state/${kind}/agent.json`))
  const ours: { file: string; state: Record<string, unknown> }[] = []
  for (const file of files) {
    const state = await readState($, file)
    if (state.state === 'working' && state.pid === pid) { ours.push({ file, state }) }
  }
  if (ours.length === 0) { return }
  const running = new Set((await $.agent.list()).filter(agent => agent.kind === 'local_agent' && LIVE.has(agent.status)).map(({ id }) => id))
  for (const { file, state } of ours) {
    if (typeof state.agent === 'string' && running.has(state.agent)) { continue }
    const { pid: _pid, ...rest } = state
    await writeState($, file, rest)
  }
}
