import type { Ui } from './pane'
import type { Snapshot } from '../types'

// The one place the pane draws a failure's own text (#839): fixed rows at its bottom, cut to fit.

const ROWS = 3
const HEADING = 'ERROR'

export const failureRowCount = ({ failureDetail }: Snapshot) => (failureDetail ? ROWS : 0)

export function failureRows({ Box, Text }: Ui, { failureDetail }: Snapshot) {
  if (!failureDetail) { return null }
  return (
    <Box key="failure" flexDirection="column" flexShrink={0} height={ROWS} overflow="hidden">
      <Text bold={true} color="error">{HEADING}</Text>
      <Box height={ROWS - 1} overflow="hidden">
        <Text color="error" wrap="wrap">{failureDetail}</Text>
      </Box>
    </Box>
  )
}
