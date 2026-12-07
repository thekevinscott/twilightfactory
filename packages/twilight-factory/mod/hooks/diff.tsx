import type { ElementTable } from 'claude-code'

import { BACK, diffColor } from './format'
import { DIFF_PAGE, session } from './pane'

const stay = () => undefined

const markLabel = (Text: ElementTable['Text']) => (session.busy.has('mark') ? <Text color="warning">{MARKING}</Text> : MARK)

const MARK = 'mark reviewed'
const MARKING = 'marking reviewed…'

export const diffView = ({ Box, Button, Text }: ElementTable, lines: string[], page: number, back: () => void, turn: (page: number) => void, mark: () => void, url: string) => {
  const start = page * DIFF_PAGE
  const end = Math.min(lines.length, start + DIFF_PAGE)
  return (
    <Box flexDirection="column">
      {/* Drawn reversed, so mark reviewed sits right of back, the site's URL right of both, and Tab goes from back to the first file. */}
      <Box flexDirection="row-reverse" justifyContent="flex-end" gap={4}>
        {url ? <Text dimColor={true}>{url}</Text> : null}
        <Button key="mark" plain={true} hotkey="m" onPress={mark}>
          {markLabel(Text)}
        </Button>
        <Button key="back" plain={true} autoFocus={true} onPress={back}>
          <Text dimColor={true}>{BACK}</Text>
        </Button>
      </Box>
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
