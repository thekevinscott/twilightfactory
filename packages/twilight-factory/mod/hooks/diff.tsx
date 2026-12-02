import type { ElementTable } from 'claude-code'

import { BACK, diffColor } from './format'

const stay = () => undefined

export const diffView = ({ Box, Button, Text }: ElementTable, lines: string[], back: () => void) => {
  return (
    <Box flexDirection="column">
      <Button key="back" plain={true} autoFocus={true} onPress={back}>
        <Text dimColor={true}>{BACK}</Text>
      </Button>
      {/* A file's header is a Button, so Tab walks the diff file by file; the arrows scroll by a line. */}
      {lines.map((line, index) =>
        line.startsWith('diff --git ') ? (
          <Box key={line} height={1} overflow="hidden">
            <Button key={line} plain={true} onPress={stay}>
              <Text>{line}</Text>
            </Button>
          </Box>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: a diff's lines repeat, and their order is their identity.
          <Text key={`${index}`} color={diffColor(line)} wrap="truncate-end">{line || ' '}</Text>
        ),
      )}
    </Box>
  )
}
