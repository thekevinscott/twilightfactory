import { atom, read, update } from 'claude-code'
import type { EngineInterface, UiPressArgument } from 'claude-code'

import { TICK_MS, hex } from './fade'
import { owns, startable } from './issue'
import { runJson } from './failure'
import { cliPath, row, rowIcon } from './format'
import { PANE, TITLE, resize, session, treeRows } from './pane'
import type { Render$, Ui } from './pane'
import type { Fading, Issue, IssueDetail, Opened, Running, Snapshot } from '../types'

const fading = atom({ plugin: 'tf', key: 'fading' } as const, { now: 0, issues: [] } as Fading, { shape: 'fading-1' })
const opened = atom({ plugin: 'tf', key: 'opened' } as const, { number: 0 } as Opened, { shape: 'opened-1' })
const snapshot = atom({ plugin: 'tf', key: 'snapshot' } as const, { issues: [] } as Snapshot, { shape: 'snapshot-2' })

// An epic's number sits 5 columns in, past its icon and ▸; a sub-issue sits past that, as it carries no icon of its own.
const SUB_INDENT = ' '.repeat(7)

let ticking: { cancel: () => void } | undefined

async function tick($: EngineInterface) {
  const now = await $.clock.now()
  const { issues } = await update($, fading, last => ({ now, issues: last.issues.filter(({ start }) => now - start < session.hold + session.duration) }))
  if (issues.length === 0) {
    ticking?.cancel()
    ticking = undefined
  }
}

function startTicking($: EngineInterface) {
  if (ticking === undefined) { ticking = $.clock.every(TICK_MS, () => void tick($)) }
}

// A session that starts with rows still fading carries on fading them.
export async function resumeFading($: EngineInterface) {
  if ((await read($, fading)).issues.length > 0) { startTicking($) }
}

const FIXED = '✅'
const NOT_PLANNED = '🚫'

const gone = (previous: Issue[], current: Issue[], known: Set<number>) => {
  const still = new Set(current.map(({ number }) => number))
  return previous.filter(({ number }) => !(still.has(number) || known.has(number)))
}

// Read before the open list drops them, so a row never shows without its icon. A failed read counts as fixed (#914).
export async function closedIcons($: EngineInterface, previous: Issue[], current: Issue[]) {
  const known = new Set((await read($, fading)).issues.map(({ issue }) => issue.number))
  const iconOf = async ({ number }: Issue) => {
    const { value } = await runJson<IssueDetail>($, ['node', cliPath($.plugin.root), 'issue', String(number), '--json'])
    return [number, value?.stateReason === 'not_planned' ? NOT_PLANNED : FIXED] as const
  }
  return new Map(await Promise.all(gone(previous, current, known).map(iconOf)))
}

// An issue that leaves the open list stays as a purple row, ✅ when fixed and 🚫 when closed without a fix, holds at full
// colour, then fades and goes. A lagging read of GitHub can list it open again meanwhile; its fading row wins until the fade ends (#715).
export async function trackClosed($: EngineInterface, previous: Issue[], current: Issue[], icons: Map<number, string>) {
  const now = await $.clock.now()
  const { issues } = await update($, fading, last => {
    const left = gone(previous, current, new Set(last.issues.map(({ issue }) => issue.number)))
    const closed = left.map(issue => ({ issue: { ...issue, state: 'closed' as const, icon: icons.get(issue.number) ?? FIXED }, start: now }))
    return { now, issues: [...last.issues, ...closed] }
  })
  if (issues.length > 0) { startTicking($) }
}

const AT_WORK = '🤖'

// An open issue or sub-issue with one of this session's agents at work on it shows a robot (#659, #682).
// The mod starts each as `issue #N`.
const atWork =
  (live: Running[]) =>
  (issue: Issue): Issue => {
    const subIssues = issue.subIssues?.map(atWork(live))
    const marked = subIssues ? { ...issue, subIssues } : issue
    return issue.state === 'open' && live.some(({ description }) => description === `issue #${issue.number}`) ? { ...marked, icon: AT_WORK } : marked
  }

// Newest first, as tf state lists them, so a fading row keeps its place. A fading row wins over a lagging read that lists it open (#715).
const listed = (issues: Issue[], faded: Fading) => {
  const fadingNow = new Set(faded.issues.map(({ issue }) => issue.number))
  return [...issues.filter(({ number }) => !fadingNow.has(number)), ...faded.issues.map(({ issue }) => issue)].sort((a, b) => b.number - a.number)
}

export const rowKeys = (shown: Snapshot, faded: Fading, open: number[], room: number) =>
  treeRows(listed(shown.issues, faded), open)
    .slice(0, room)
    .map(({ issue }) => `#${issue.number}`)

async function loadIssue($: EngineInterface, number: number) {
  const { value, failure } = await runJson<IssueDetail>($, ['node', cliPath($.plugin.root), 'issue', String(number), '--json'])
  const loaded: Opened = value ? { number, issue: value } : { number, failure }
  await update($, opened, last => (last.number === number ? loaded : last))
  await resize($)
}

// An issue view that shows a tf crash reads again once tf answers, as it does mid-rebuild (#734).
export async function rereadCrashedIssue($: EngineInterface) {
  const { number, failure } = await read($, opened)
  if (number !== 0 && failure) { await loadIssue($, number) }
}

// Drills down into the issue, as tf's own pane does, until Escape.
export async function openIssue($: EngineInterface, picked: number) {
  await update($, opened, () => ({ number: picked }))
  // The ring keeps its place in the pane, so it would land wherever the row's index falls in the issue view. It goes on
  // start agent, else on the issue's agent, else on Esc back.
  const agents = await $.agent.list()
  const ringOn = (key: string) => $.ui.focus({ requestId: PANE, key })
  if (startable((await read($, snapshot)).issues, picked, agents)) { await ringOn('start-agent') }
  else { await ringOn(agents.some(owns(picked)) ? 'agent' : 'back') }
  await loadIssue($, picked)
}

// A row is a Button, keyed by its number, so ctrl+x tab, the arrows and a click reach it. Enter, taken in keys.ts,
// opens it; a click only puts the ring on it (#873). A click leaves the keys with the prompt, which denies the ring
// any move, so the press takes them for the pane first (#918).
export function issueRows($: Render$, { Box, Button, Text }: Ui, shown: Snapshot, faded: Fading, open: number[], room: number, live: Running[]) {
  const pick = async ({ element }: UiPressArgument) => {
    await $.ui.open({ id: PANE, title: TITLE, rows: session.paneRows, focus: true }).catch(() => undefined)
    await $.ui.focus({ requestId: PANE, key: element }).catch(() => undefined)
  }
  const starts = new Map(faded.issues.map(({ issue, start }) => [issue.number, start]))
  const rows = listed(shown.issues.map(atWork(live)), faded)
  const color = (issue: Issue) => {
    const start = starts.get(issue.number)
    return start === undefined ? undefined : hex(Math.min(1, Math.max(0, 1 - (faded.now - start - session.hold) / session.duration)))
  }
  // The icon sits outside the button, then a blank cell the focus ring never paints. Claude Code skips that unchanged
  // cell with an absolute move, so the title lands in its column even where the terminal draws an emoji narrower (#697).
  const drawn = treeRows(rows, open).slice(0, room)
  session.rows = drawn.map(({ issue }) => `#${issue.number}`)
  return drawn.map(({ issue, epic }, index) => {
    const icon = rowIcon(issue)
    const dimColor = issue.state === 'closed' && !starts.has(issue.number)
    return (
      <Box key={`#${issue.number}`} height={1} overflow="hidden">
        <Box flexShrink={0}>
          {epic === undefined ? null : <Text>{SUB_INDENT}</Text>}
          {icon ? <Text color={color(issue)} dimColor={dimColor}>{`${icon} `}</Text> : null}
        </Box>
        <Button key={`#${issue.number}`} plain={true} autoFocus={index === 0 || undefined} onPress={pick}>
          <Text color={color(issue)} dimColor={dimColor}>
            {row(issue, shown.main?.fixing?.includes(issue.number) ? shown.phase : undefined, open.includes(issue.number))}
            {issue.note ? <Text dimColor={true}>{`  ${issue.note}`}</Text> : null}
          </Text>
        </Button>
      </Box>
    )
  })
}
