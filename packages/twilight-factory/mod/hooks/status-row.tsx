import { atom, read, update } from 'claude-code'
import type { UiPressArgument } from 'claude-code'

import { status } from './format'
import { menuItems, runChoice } from './menu'
import { resize, session } from './pane'
import type { Render$, Ui } from './pane'
import { cut } from './release'
import { openReview } from './review'
import { cells, GAP, runningButtons } from './running'
import type { RunMenu, Running, Snapshot } from '../types'

const menu = atom({ plugin: 'tf', key: 'menu' } as const, { open: false } as RunMenu, { shape: 'menu-1' })
const snapshot = atom({ plugin: 'tf', key: 'snapshot' } as const, { issues: [] } as Snapshot, { shape: 'snapshot-1' })

export function statusRow($: Render$, ui: Ui, shown: Snapshot, live: Running[], columns: number) {
  const { Box, Button, Text } = ui
  const toggleMenu = async () => {
    await update($, menu, last => ({ open: !last.open }))
    await resize($)
  }
  const { review, release = { due: false } } = shown
  const pressReview = () => void openReview($, review?.from)
  const pressRelease = () => void cut($, release)
  const watch = ({ element }: UiPressArgument) => void $.ui.view({ agentId: element.slice('agent:'.length) })
  const releaseText = release.due ? 'release due' : 'release'
  const room = columns - cells(status(shown)) - (review ? GAP + cells(review.text) : 0) - GAP - cells(releaseText)
  return (
    <Box flexDirection="row" gap={2}>
      <Button key="status" plain={true} onPress={toggleMenu}>
        <Text>{status(shown)}</Text>
      </Button>
      {runningButtons(ui, live, room, watch)}
      {review ? (
        <Button key="review" plain={true} onPress={pressReview}>
          <Text color={review.full ? 'error' : 'warning'}>{review.text}</Text>
        </Button>
      ) : null}
      <Button key="release" plain={true} onPress={pressRelease}>
        <Text bold={release.due} color={release.due ? 'warning' : undefined} dimColor={!release.due}>{releaseText}</Text>
      </Button>
    </Box>
  )
}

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
