import type { EngineInterface } from 'claude-code'

import { claudePid, refusal } from './session'

// tf's START_AGENT and STOP_AGENT, printed by `tf run` (src/agent-requests.ts, #805).
interface Start { name: string; dir: string; stateFile: string; prompt: string; seen?: string }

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

// The state file names the subagent and this session's pid, which tf reads as "agent process alive?".
async function start($: EngineInterface, cwd: string, { name, dir, stateFile, prompt, seen }: Start) {
  if (await refusal($, cwd, 'agent')) { return }
  const [running] = await live($, name)
  const agentId = running?.id ?? (await $.agent.spawn({ prompt, description: name, subagentType: 'tf-worker', cwd: dir })).agentId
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
  if (!(agent && /^(?:issue|pr) #\d+$/.test(agent.description))) { return }
  const stateFile = `${agent.cwd}/.state/${agent.description.startsWith('pr ') ? 'pr' : 'agent'}/agent.json`
  const state = await readState($, stateFile)
  if (state.agent !== agentId) { return }
  const { pid: _pid, ...rest } = state
  await writeState($, stateFile, answered ? { ...state, state: 'complete' } : rest)
}
