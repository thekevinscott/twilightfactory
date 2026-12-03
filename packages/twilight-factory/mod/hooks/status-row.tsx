import { atom, read, update } from 'claude-code'
import type { UiPressArgument } from 'claude-code'

import { status, statusParts } from './format'
import { MENU, menuItems, runChoice } from './menu'
import { resize, session } from './pane'
import type { Render$, Ui } from './pane'
import { cut } from './release'
import { openReview } from './review'
import type { RunMenu, Snapshot } from '../types'

const menu = atom({ plugin: 'tf', key: 'menu' } as const, { open: false } as RunMenu, { shape: 'menu-1' })
const snapshot = atom({ plugin: 'tf', key: 'snapshot' } as const, { issues: [] } as Snapshot, { shape: 'snapshot-1' })

const GAP = 2

// Cells a text takes on the terminal: an emoji drawn as one takes two.
const cells = (text: string) => [...text].reduce((sum, char) => sum + (/\p{Emoji_Presentation}/u.test(char) ? 2 : 1), 0)

// Status, review and release only, as tf's top row: agents show as a robot on their issue rows.
export function statusRow($: Render$, ui: Ui, shown: Snapshot, columns: number) {
  const { Box, Button, Text } = ui
  const toggleMenu = async () => {
    await update($, menu, last => ({ open: !last.open }))
    await resize($)
  }
  const { review, release = { due: false } } = shown
  const pressReview = () => void openReview($, review?.from)
  const pressRelease = () => void cut($, release)
  const releaseText = release.due ? 'release due' : 'release'
  const fits = (text: string) => cells(status(shown)) + GAP + cells(text) + GAP + cells(releaseText) <= columns
  const reviewText = review && !fits(review.text) && review.bare ? review.bare : review?.text
  // The icon sits outside the button, then a blank cell the focus ring never paints, as on the issue rows (#697).
  const { icon, text: stateText } = statusParts(shown)
  return (
    <Box flexDirection="row" gap={2}>
      <Box flexDirection="row">
        {icon ? <Text>{`${icon} `}</Text> : null}
        <Button key="status" plain={true} onPress={toggleMenu}>
          <Text>{stateText}</Text>
        </Button>
      </Box>
      {review ? (
        <Button key="review" plain={true} onPress={pressReview}>
          <Text color={review.full ? 'error' : 'warning'}>{reviewText}</Text>
        </Button>
      ) : null}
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

// The status row's menu, open under it until a pick.
export async function statusMenu($: Render$, ui: Ui, autoMode: boolean) {
  const choose = async ({ element }: UiPressArgument) => {
    await update($, menu, () => ({ open: false }))
    await resize($)
    // The next refresh reads auto mode back from the file; until then the menu shows the turn.
    if ((await runChoice($, session.cwd, element, autoMode)) && element === 'auto') { await update($, snapshot, last => ({ ...last, autoMode: !autoMode })) }
  }
  return (await read($, menu)).open ? menuItems(ui, autoMode, choose) : []
}
