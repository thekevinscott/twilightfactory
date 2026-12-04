import type { ElementTable } from 'claude-code'

import { BACK, diffColor } from './format'
import { DIFF_PAGE } from './pane'

const stay = () => undefined

export const diffView = ({ Box, Button, Text }: ElementTable, lines: string[], page: number, back: () => void, turn: (page: number) => void) => {
  const start = page * DIFF_PAGE
  const end = Math.min(lines.length, start + DIFF_PAGE)
  return (
    <Box flexDirection="column">
      <Button key="back" plain={true} autoFocus={true} onPress={back}>
        <Text dimColor={true}>{BACK}</Text>
      </Button>
      {page > 0 ? (
        <Button key="earlier" plain={true} onPress={() => turn(page - 1)}>
          <Text dimColor={true}>{`↑ lines ${start - DIFF_PAGE + 1}–${start} of ${lines.length}`}</Text>
        </Button>
      ) : null}
      {/* A file's header is a Button, so Tab walks the diff file by file; the arrows scroll by a line. */}
      {lines.slice(start, end).map((line, index) =>
        line.startsWith('diff --git ') ? (
          <Box key={line} height={1} overflow="hidden">
            <Button key={line} plain={true} onPress={stay}>
              <Text>{line}</Text>
            </Button>
          </Box>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: a diff's lines repeat, and their order is their identity.
          <Text key={`${start + index}`} color={diffColor(line)} wrap="truncate-end">{line || ' '}</Text>
        ),
      )}
      {end < lines.length ? (
        <Button key="later" plain={true} onPress={() => turn(page + 1)}>
          <Text dimColor={true}>{`↓ lines ${end + 1}–${Math.min(lines.length, end + DIFF_PAGE)} of ${lines.length}`}</Text>
        </Button>
      ) : null}
    </Box>
  )
}
