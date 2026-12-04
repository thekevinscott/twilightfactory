import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, UiPressArgument } from 'claude-code'

import { cells, status, statusParts } from './format'
import { MENU, menuItems, runChoice } from './menu'
import { PANE, TITLE, resize, session } from './pane'
import type { Render$, Ui } from './pane'
import { cut } from './release'
import { openReview } from './review'
import type { Opened, RunMenu, Snapshot } from '../types'

const menu = atom({ plugin: 'tf', key: 'menu' } as const, { open: false } as RunMenu, { shape: 'menu-1' })
const diff = atom({ plugin: 'tf', key: 'diff' } as const, [] as string[], { shape: 'diff-1' })
const opened = atom({ plugin: 'tf', key: 'opened' } as const, { number: 0 } as Opened, { shape: 'opened-1' })

const GAP = 2

// Status, review and release only, as tf's top row: agents show as a robot on their issue rows.
// Three columns: the state left, the review bar centered in the pane, or pushed right of a long state, and release right.
export function statusRow($: Render$, ui: Ui, shown: Snapshot, columns: number) {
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
  const pressReview = () => void openReview($, columns, review?.from)
  const pressRelease = () => void cut($, release)
  const releaseText = release.due ? 'release due' : 'release'
  const fits = (text: string) => cells(status(shown)) + GAP + cells(text) + GAP + cells(releaseText) <= columns
  const reviewText = review && !fits(review.text) && review.bare ? review.bare : review?.text
  // The icon sits outside the button, then a blank cell the focus ring never paints, as on the issue rows (#697).
  const { icon, text: stateText } = statusParts(shown)
  const stateCells = (icon ? cells(icon) + 1 : 0) + cells(stateText)
  const reviewGap = Math.max(GAP, Math.floor((columns - cells(reviewText ?? '')) / 2) - stateCells)
  return (
    <Box flexDirection="row" width={columns}>
      <Box flexDirection="row">
        {icon ? <Text>{`${icon} `}</Text> : null}
        <Button key="status" plain={true} onPress={toggleMenu}>
          <Text>{stateText}</Text>
        </Button>
      </Box>
      {review ? <Box width={reviewGap} /> : null}
      {review ? (
        <Button key="review" plain={true} onPress={pressReview}>
          <Text color={review.full ? 'error' : 'warning'}>{reviewText}</Text>
        </Button>
      ) : null}
      <Box flexGrow={1} minWidth={GAP} />
      <Button key="release" plain={true} onPress={pressRelease}>
        <Text bold={release.due} color={release.due ? 'warning' : undefined} dimColor={!release.due}>{releaseText}</Text>
      </Button>
    </Box>
  )
}

// The keys of what statusRow and an open menu draw, in order.
export const statusKeys = ({ review }: Snapshot, menuOpen: boolean) => [
  'status',
  ...(review ? ['review'] : []),
  'release',
  ...(menuOpen ? MENU : []),
]

// Where an arrow moves the ring on or onto the status row, if it does, given the keys as drawn: the row is one stop
// for up and down, and left and right walk it (#954).
export function statusRowMove(drawn: string[], ringed: string | undefined, key: 'up' | 'down' | 'left' | 'right') {
  const end = drawn.indexOf('release')
  if (end < 0 || ringed === undefined) { return }
  if (key === 'up') { return drawn[end + 1] === ringed ? 'status' : undefined }
  const at = drawn.slice(0, end + 1).indexOf(ringed)
  if (at < 0) { return }
  if (key === 'down') { return drawn[end + 1] }
  if (key === 'left') { return drawn[at - 1] }
  return at < end ? drawn[at + 1] : undefined
}

// The status row's menu, open under it until a pick or Escape.
export async function statusMenu($: Render$, ui: Ui) {
  const choose = async ({ element }: UiPressArgument) => {
    await update($, menu, () => ({ open: false }))
    await resize($)
    await runChoice($, session.cwd, element)
  }
  return (await read($, menu)).open ? menuItems(ui, choose) : []
}

async function closeMenu($: EngineInterface) {
  await update($, menu, () => ({ open: false }))
  await resize($)
  await $.ui.focus({ requestId: PANE, key: 'status' }).catch(() => undefined)
}

// The menu stays open behind an issue or the review, where Escape belongs to them.
const menuShown = async ($: EngineInterface) =>
  (await read($, menu)).open && (await read($, opened)).number === 0 && (await read($, diff)).length === 0

// The key goes on unanswered after 50 ms, so closeMenu is not awaited.
export function menuEscape(on: Parameters<Register>[0]) {
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'escape' }, async ($, e, next) => {
    if (!(await menuShown($))) { return next(e) }
    void closeMenu($)
    return {}
  })
}
