import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { clearBusy, markBusy } from './busy'
import { denied, exited, FAILED, runJson, thrown } from './failure'
import { cliPath } from './format'
import { run } from './home'
import { PANE, resize, scheduledRows, session } from './pane'
import type { Ui } from './pane'
import { claudePid, refusal } from './session'
import type { ScheduledAgent, ScheduledView } from '../types'

// The robot button lists the agents in agents/<name>/ with their next run, and starts one now as its cron would
// (#1239): in .worktrees/agent-<name> from origin/main, briefed with its system.md, with the state file a scheduled
// run writes (packages/state-machines/scheduled/README.md).

const scheduled = atom({ plugin: 'tf', key: 'scheduled' } as const, { open: false } as ScheduledView, { shape: 'scheduled-1' })

const REFOCUS_MS = 50
const WIDTH = 48
const LIVE = new Set(['pending', 'running', 'waiting'])

export const ROBOT = '🤖'

const BACK = 'scheduled-back'
const ESC_HINT = 'Esc close'
const NONE = 'No scheduled agents.'

const rowKey = (name: string) => `scheduled-${name}`

// Cron times are UTC, so the list says so rather than move them to the host's zone.
const shownFire = (iso: string | undefined) => (iso ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : 'no next run')

async function load($: EngineInterface) {
  const { value, failure } = await runJson<ScheduledAgent[]>($, ['node', cliPath($.plugin.root), 'agents', '--json'])
  await update($, scheduled, last => ({ open: last.open, ...(value ? { agents: value } : { failure }) }))
  await resize($)
}

// Claude Code skips the pane's own ui.focus hook for a focus the mod raises off a key, so the ring is recorded here.
function refocus($: EngineInterface, key: string) {
  $.clock.after(REFOCUS_MS, () => {
    session.ringed = key
    void $.ui.focus({ requestId: PANE, key }).catch(() => undefined)
  })
}

// The ring starts on the Esc hint; Down walks the agents.
export async function openScheduled($: EngineInterface) {
  await update($, scheduled, () => ({ open: true }))
  await load($)
  refocus($, BACK)
}

async function closeScheduled($: EngineInterface) {
  await update($, scheduled, () => ({ open: false }))
  await resize($)
  refocus($, 'scheduled')
}

export async function scheduledOpen($: EngineInterface) {
  return (await read($, scheduled)).open
}

// The key goes on unanswered after 50 ms, so closeScheduled is not awaited.
export function scheduledKeys(on: Parameters<Register>[0]) {
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'escape' }, async ($, e, next) => {
    if (!(await scheduledOpen($))) { return next(e) }
    void closeScheduled($)
    return {}
  })
}

// Commits tf hasn't pushed are a run's work, so a new run never resets them away.
async function undelivered($: EngineInterface, dir: string) {
  const { exitCode, stdout } = await run($, ['git', 'rev-list', '--count', 'HEAD', '--not', '--remotes=origin'], { cwd: dir })
  return exitCode === 0 && Number(stdout.trim()) > 0
}

// The worktree stays between runs: a new run resets it to origin/main, as NEW_RUN does. Why not, if it couldn't.
async function freshWorktree($: EngineInterface, top: string, name: string) {
  const dir = `${top}/.worktrees/agent-${name}`
  await run($, ['git', 'fetch', '-q', 'origin', 'main'], { cwd: top })
  const exists = await $.fs.exists(dir)
  if (exists && (await undelivered($, dir))) { return { dir, why: 'unpushed commits' } }
  const argv = exists ? ['git', 'reset', '-q', '--hard', 'origin/main'] : ['git', 'worktree', 'add', '-q', dir, '-B', `agent-${name}`, 'origin/main']
  const made = await run($, argv, { cwd: exists ? dir : top })
  return { dir, why: made.exitCode === 0 ? undefined : `git ${FAILED[exited($, argv, made)]}` }
}

async function spawnRun($: EngineInterface, cwd: string, { name, due }: ScheduledAgent) {
  const description = `agent ${name}`
  if ((await $.agent.list()).some(agent => agent.description === description && LIVE.has(agent.status))) {
    $.ui.toast(`tf: ${name} is already running`)
    return
  }
  const top = (await run($, ['git', 'rev-parse', '--show-toplevel'], { cwd })).stdout.trim()
  const { dir, why } = await freshWorktree($, top, name)
  if (why) {
    $.ui.toast(`tf: ${name} not started: ${why}`)
    return
  }
  const brief = await $.fs.read(`${dir}/agents/${name}/system.md`).catch(() => '')
  if (!brief) {
    $.ui.toast(`tf: ${name} not started: no system.md on main`)
    return
  }
  // <FLAG:2> A tf-worker, as tf starts issue agents: the README says a scheduled agent never touches GitHub.
  const { deny, agentId } = await $.agent.spawn({ prompt: brief, description, subagentType: 'tf-worker', cwd: dir })
  if (deny) {
    $.ui.toast(`tf: ${name} not started: ${FAILED[denied($, description, deny)]}`)
    return
  }
  // <FLAG:1> Delivering the run's commits and reports is tf's loop's, once it runs scheduled agents (#1125): this
  // state file is what it reads.
  const state = { state: 'working', tries: 0, ...(due ? { due } : {}), pid: Number(await claudePid($)), ...(agentId ? { agent: agentId } : {}) }
  await $.fs.write(`${dir}/.state/scheduled/agent.json`, `${JSON.stringify(state)}\n`)
  $.ui.toast(`tf: ${name} started`)
}

async function startRun($: EngineInterface, agent: ScheduledAgent) {
  const busy = `agent ${agent.name}`
  markBusy($, busy)
  try {
    const refused = await refusal($, session.cwd, 'agent')
    if (refused) {
      $.ui.toast(`tf: ${agent.name} not started: ${FAILED[refused]}`)
      return
    }
    const cwd = session.cwd ?? '.'
    await spawnRun($, cwd, agent).catch((error: unknown) => $.ui.toast(`tf: ${agent.name} not started: ${FAILED[thrown($, ['git'], error)]}`))
  } finally {
    clearBusy($, busy)
  }
}

// Kevin confirms in a dialog, as for a release.
async function confirmRun($: EngineInterface, agent: ScheduledAgent) {
  const answer = await $.ui.ask(`Run ${agent.name} now?`, ['Run', 'Cancel']).catch(() => 'Cancel')
  if (answer !== 'Run') { return }
  await closeScheduled($)
  await startRun($, agent)
}

// A popover over the list under the robot button, as the settings' is: two columns, the agent's name and its next run.
// Its keys in order, for the ring.
export async function scheduledPopover($: EngineInterface, { Box, Button, Text }: Ui, columns: number) {
  const view = await read($, scheduled)
  if (!view.open) { return }
  const { agents, failure } = view
  const listed = agents ?? []
  const width = Math.min(columns, WIDTH)
  // Padded to the popover's width, so it paints over the row beneath.
  const pad = (text: string) => text.padEnd(width - 2)
  const nameWidth = Math.max(0, ...listed.map(({ name }) => name.length)) + 2
  const empty = failure ? <Text color="error">{pad(`tf ${FAILED[failure]}`)}</Text> : <Text dimColor={true}>{pad(agents ? NONE : 'loading…')}</Text>
  const element = (
    <Box position="absolute" top={1} right={0} width={width} flexDirection="column" borderStyle="round">
      <Button key={BACK} plain={true} onPress={() => void closeScheduled($)}>
        <Text dimColor={true}>{pad(ESC_HINT)}</Text>
      </Button>
      {listed.length === 0
        ? empty
        : listed.map(agent => (
            <Button key={rowKey(agent.name)} plain={true} onPress={() => void confirmRun($, agent)}>
              <Text>{pad(`${agent.name.padEnd(nameWidth)}${shownFire(agent.next)}`)}</Text>
            </Button>
          ))}
    </Box>
  )
  return { element, keys: [BACK, ...listed.map(({ name }) => rowKey(name))], rows: scheduledRows(view) }
}
