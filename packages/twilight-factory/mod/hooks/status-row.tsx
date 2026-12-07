import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, UiPressArgument } from 'claude-code'

import { DISCLOSURE_CELLS, EMPTY, FULL, LEAD_CELLS, lead } from './columns'
import type { Style } from './columns'
import { spinFrame } from './fade'
import { cells, clip, fitTo, progressText, statusParts } from './format'
import { MENU, menuItems, runChoice } from './menu'
import { PANE, TITLE, resize, session } from './pane'
import type { Render$, Ui } from './pane'
import { cut } from './release'
import { kindOf } from './table'
import type { Arrow } from './table'
import { openReview } from './review'
import { ROBOT, openScheduled, scheduledOpen } from './scheduled'
import { SETTINGS_ICON, openSettings, settingsOpen } from './settings'
import type { Opened, Release, Review, RunMenu, Snapshot } from '../types'

const menu = atom({ plugin: 'tf', key: 'menu' } as const, { open: false } as RunMenu, { shape: 'menu-1' })
const reviewView = atom({ plugin: 'tf', key: 'review' } as const, { open: false, url: '' } as Review, { shape: 'review-1' })
const opened = atom({ plugin: 'tf', key: 'opened' } as const, { number: 0 } as Opened, { shape: 'opened-1' })

const GAP = 2

const statusDot = ({ main }: Snapshot, icon: string, now: number) => {
  if (session.busy.has('status')) { return spinFrame(now, session.spinFrame) }
  if (main?.running) { return FULL }
  return icon === '🟢' ? '' : EMPTY
}

// Theme names, so the dot follows Claude Code's light and dark themes (#992).
const dotStyle = ({ main, failure, error }: Snapshot): Style => {
  if (session.busy.has('status')) { return { color: 'warning' } }
  if (main?.phase === 'question' && (main.fixing?.length ?? 0) > 0) { return { color: 'warning' } }
  if (failure || error || main?.state === 'FILE_ISSUE' || (main?.fixing?.length ?? 0) > 0) { return { color: 'error' } }
  return main?.running ? { color: 'success' } : { dimColor: true }
}

const releaseLabel = ({ due }: Release) => {
  if (session.busy.has('release')) { return { text: 'releasing…', style: { color: 'warning' } } }
  return due ? { text: 'release due', style: { bold: true, color: 'warning' } } : { text: 'release', style: { dimColor: true } }
}

const SEPARATOR = ' · '

// A running tests run's bar and count after the state, then how many failed and the first failed name, cut to `room`.
const runProgress = ({ main }: Snapshot, room: number) => {
  const progress = main?.running ? main.progress : undefined
  if (!progress) { return }
  const count = ` ${progressText(progress)}`
  const [first = ''] = progress.failed
  if (!first) { return { count, cells: cells(count) } }
  const failed = `${progress.failed.length} failed`
  const name = fitTo(` ${first}`, room - cells(count) - cells(SEPARATOR) - cells(failed))
  return { count, failed, name, cells: cells(count) + cells(SEPARATOR) + cells(failed) + cells(name) }
}

function progressTexts({ Text }: Ui, { count, failed, name }: NonNullable<ReturnType<typeof runProgress>>) {
  return [
    <Text key="count">{count}</Text>,
    ...(failed ? [<Text key="separator">{SEPARATOR}</Text>, <Text key="failed" color="error">{failed}</Text>] : []),
    ...(name ? [<Text key="name">{name}</Text>] : []),
  ]
}

// Status, review, release, scheduled agents and settings only, as tf's top row: issue agents show as a robot on their
// issue rows. Four columns: the state left, the review bar centered in the pane, or pushed right of a long state, then
// release, the scheduled agents' robot (#1239) and settings right.
export function statusRow($: Render$, ui: Ui, shown: Snapshot, columns: number, now: number) {
  const { Box, Button, Text } = ui
  // An open menu takes the keys and rings its first item, as a click on an issue row does (#918, #951).
  const toggleMenu = async () => {
    const { open } = await update($, menu, last => ({ open: !last.open }))
    await resize($)
    if (!open) { return }
    await $.ui.open({ id: PANE, title: TITLE, rows: session.paneRows, focus: true }).catch(() => undefined)
    await $.ui.focus({ requestId: PANE, key: MENU[0] }).catch(() => undefined)
  }
  const { review, release = { due: false } } = shown
  const pressReview = () => void openReview($)
  const pressRelease = () => void cut($, release)
  const pressSettings = () => void openSettings($)
  const pressScheduled = () => void openScheduled($)
  const { text: releaseText, style: releaseStyle } = releaseLabel(release)
  const settingsCells = GAP + cells(ROBOT) + GAP + cells(SETTINGS_ICON)
  // The icon and dot sit outside the button, as on the issue rows. The dot is full while tests run on main, and blank
  // while it passes (#991).
  const { icon, text: stateLabel } = statusParts(shown)
  // A passing main reads only its icon, which sits outside the button, so the ring would have nothing to draw (#1068).
  const fullState = stateLabel || 'passing'
  const dot = statusDot(shown, icon, now)
  const reviewMin = review ? GAP + cells(review.bare ?? review.text) : 0
  const progress = runProgress(shown, columns - LEAD_CELLS - cells(fullState) - reviewMin - GAP - cells(releaseText) - settingsCells)
  const progressCells = progress?.cells ?? 0
  const rest = (text: string | undefined) => (text === undefined ? 0 : GAP + cells(text)) + GAP + cells(releaseText) + settingsCells
  const fits = (text: string) => LEAD_CELLS + cells(fullState) + progressCells + rest(text) <= columns
  const reviewText = review && !fits(review.text) && review.bare ? review.bare : review?.text
  // A state too long even beside the bare bar is cut, so the gaps between the buttons stay.
  const stateText = clip(fullState, columns - LEAD_CELLS - progressCells - rest(reviewText))
  const stateCells = LEAD_CELLS + cells(stateText) + progressCells
  // Centered right of the blank disclosure column, so it sits midway between the state's icon and release.
  const reviewGap = Math.max(GAP, Math.floor((columns - settingsCells - DISCLOSURE_CELLS - cells(reviewText ?? '')) / 2) - (stateCells - DISCLOSURE_CELLS))
  return (
    <Box flexDirection="row" width={columns}>
      <Box flexDirection="row">
        <Box width={DISCLOSURE_CELLS} flexShrink={0} />
        {lead(ui, icon, dot, {}, dotStyle(shown))}
        <Button key="status" plain={true} onPress={toggleMenu}>
          <Text>{stateText}</Text>
        </Button>
        {progress ? progressTexts(ui, progress) : null}
      </Box>
      {review ? <Box width={reviewGap} /> : null}
      {review ? (
        <Button key="review" plain={true} onPress={pressReview}>
          <Text color={review.full ? 'error' : 'warning'}>{reviewText}</Text>
        </Button>
      ) : null}
      <Box flexGrow={1} minWidth={GAP} />
      <Button key="release" plain={true} onPress={pressRelease}>
        <Text {...releaseStyle}>{releaseText}</Text>
      </Button>
      <Box width={GAP} flexShrink={0} />
      <Button key="scheduled" plain={true} onPress={pressScheduled}>
        <Text>{ROBOT}</Text>
      </Button>
      <Box width={GAP} flexShrink={0} />
      <Button key="settings" plain={true} onPress={pressSettings}>
        <Text dimColor={true}>{SETTINGS_ICON}</Text>
      </Button>
    </Box>
  )
}

// The keys of what statusRow draws, in order.
export const statusKeys = ({ review }: Snapshot) => ['status', ...(review ? ['review'] : []), 'release', 'scheduled', 'settings']

const isItem = (row: string) => (MENU as readonly string[]).includes(row)

// Up and down walk the popover's items, up from the first to the status; left and right do nothing there.
function popoverMove(items: string[], ringed: string, key: Arrow) {
  const item = items.indexOf(ringed)
  if (key === 'up') { return items[item - 1] ?? 'status' }
  return key === 'down' ? (items[item + 1] ?? ringed) : undefined
}

// Where an arrow moves the ring on or onto the status row or its popover, if it does, given the keys as drawn and the
// list's first row: the row is one stop for up and down, and left and right walk it (#954). Down lands on the first
// row's issue cell. The popover draws last, after the list (#950).
export function statusRowMove(drawn: string[], ringed: string | undefined, key: Arrow, first: string[] = []) {
  const end = drawn.indexOf('settings')
  if (end < 0 || ringed === undefined) { return }
  const items = drawn.filter(isItem)
  if (isItem(ringed)) { return popoverMove(items, ringed, key) }
  if (key === 'up' && first.includes(ringed)) { return 'status' }
  const at = drawn.slice(0, end + 1).indexOf(ringed)
  if (at < 0) { return }
  // Taken, so Claude Code's own move doesn't carry the ring on to a PR cell (#1001).
  if (key === 'up') { return ringed }
  // With no list below, taken too, or Claude Code's own move walks the row (#1081).
  if (key === 'down') { return items[0] ?? first.find(cell => kindOf(cell) === 'issue') ?? ringed }
  if (key === 'left') { return drawn[at - 1] }
  return at < end ? drawn[at + 1] : undefined
}

// Puts the ring on the row an arrow moved it to, if any.
export function focusRow($: EngineInterface, row: string | undefined) {
  if (row) { void $.ui.focus({ requestId: PANE, key: row }).catch(() => undefined) }
  return Boolean(row)
}

// The status row's menu, open until a pick or Escape: a popover over the rows below, which stay where they are (#950).
export async function statusMenu($: Render$, ui: Ui) {
  // The popover is the last thing drawn, so the ring goes back to the status rather than to the list's last row.
  const choose = async ({ element }: UiPressArgument) => {
    await closeMenu($)
    await runChoice($, session.cwd, element)
  }
  return (await read($, menu)).open ? menuItems(ui, choose) : null
}

async function closeMenu($: EngineInterface) {
  await update($, menu, () => ({ open: false }))
  await resize($)
  await $.ui.focus({ requestId: PANE, key: 'status' }).catch(() => undefined)
}

// The menu stays open behind an issue or the review, where Escape belongs to them.
async function menuShown($: EngineInterface) {
  return (await read($, menu)).open && (await read($, opened)).number === 0 && !(await read($, reviewView)).open && !(await settingsOpen($)) && !(await scheduledOpen($))
}

// The key goes on unanswered after 50 ms, so closeMenu is not awaited.
export function menuEscape(on: Parameters<Register>[0]) {
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'escape' }, async ($, e, next) => {
    if (!(await menuShown($))) { return next(e) }
    void closeMenu($)
    return {}
  })
}
