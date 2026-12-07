import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { clearBusy, markBusy } from './busy'
import { FAILED, runJson, thrown } from './failure'
import { cliPath } from './format'
import { run } from './home'
import { PANE, resize, scheduledRows, session } from './pane'
import type { Ui } from './pane'
import { refusal } from './session'
import type { ScheduledAgent, ScheduledView } from '../types'

// The robot button lists the agents in agents/<name>/ with their next run (#1239), and asks tf's loop to run one now
// (#1253; packages/state-machines/scheduled/README.md).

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

// The scheduled machine starts a run when the state file has no `due`, and tf's loop delivers it as a cron run (#1253).
// No worktree or no state file means the agent never ran, which is due already.
async function markDue($: EngineInterface, cwd: string, name: string) {
  const description = `agent ${name}`
  if ((await $.agent.list()).some(agent => agent.description === description && LIVE.has(agent.status))) {
    $.ui.toast(`tf: ${name} is already running`)
    return
  }
  const top = (await run($, ['git', 'rev-parse', '--show-toplevel'], { cwd })).stdout.trim()
  const file = `${top}/.worktrees/agent-${name}/.state/scheduled/agent.json`
  const text = await $.fs.read(file).catch(() => '')
  if (text) {
    const { due: _, ...state } = JSON.parse(text) as { state?: string; due?: string }
    // <FLAG:3> A run the state file says isn't complete is left alone; one whose pull request is still open is not
    // visible here, so its next run starts once that pull request closes.
    if (state.state !== 'complete') {
      $.ui.toast(`tf: ${name} is already running`)
      return
    }
    await $.fs.write(file, `${JSON.stringify(state)}\n`)
  }
  $.ui.toast(`tf: ${name} runs on tf's next tick`)
}

async function requestRun($: EngineInterface, agent: ScheduledAgent) {
  const busy = `agent ${agent.name}`
  markBusy($, busy)
  try {
    const refused = await refusal($, session.cwd, 'agent')
    if (refused) {
      $.ui.toast(`tf: ${agent.name} not started: ${FAILED[refused]}`)
      return
    }
    await markDue($, session.cwd ?? '.', agent.name).catch((error: unknown) => $.ui.toast(`tf: ${agent.name} not started: ${FAILED[thrown($, ['git'], error)]}`))
  } finally {
    clearBusy($, busy)
  }
}

// Kevin confirms in a dialog, as for a release.
async function confirmRun($: EngineInterface, agent: ScheduledAgent) {
  const answer = await $.ui.ask(`Run ${agent.name} now?`, ['Run', 'Cancel']).catch(() => 'Cancel')
  if (answer !== 'Run') { return }
  await closeScheduled($)
  await requestRun($, agent)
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
