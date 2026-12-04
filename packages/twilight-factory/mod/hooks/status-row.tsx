import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, UiPressArgument } from 'claude-code'

import { EMPTY, FULL, LEAD_CELLS, lead } from './columns'
import { cells, statusParts } from './format'
import { MENU, menuItems, runChoice } from './menu'
import { PANE, resize, session } from './pane'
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
  const toggleMenu = async () => {
    await update($, menu, last => ({ open: !last.open }))
    await resize($)
  }
  const { review, release = { due: false } } = shown
  const pressReview = () => void openReview($, columns, review?.from)
  const pressRelease = () => void cut($, release)
  const releaseText = release.due ? 'release due' : 'release'
  // The icon and dot sit outside the button, as on the issue rows. The dot is full while tests run on main.
  const { icon, text: stateText } = statusParts(shown)
  const stateCells = LEAD_CELLS + cells(stateText)
  const fits = (text: string) => stateCells + GAP + cells(text) + GAP + cells(releaseText) <= columns
  const reviewText = review && !fits(review.text) && review.bare ? review.bare : review?.text
  const reviewGap = Math.max(GAP, Math.floor((columns - cells(reviewText ?? '')) / 2) - stateCells)
  return (
    <Box flexDirection="row" width={columns}>
      <Box flexDirection="row">
        {lead(ui, icon, shown.main?.running ? FULL : EMPTY)}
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
