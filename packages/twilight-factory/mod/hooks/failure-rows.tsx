import type { Ui } from './pane';
import type { Snapshot } from '../types';

// The one place the pane draws a failure's own text (#839): fixed rows at its bottom, cut to fit.

const ROWS = 3;
const HEADING = 'ERROR';

const detailOf = ({ failureDetail, noticeDetail }: Snapshot) => failureDetail ?? noticeDetail;

export const failureRowCount = (snapshot: Snapshot) => (detailOf(snapshot) ? ROWS : 0);

export function failureRows({ Box, Text }: Ui, snapshot: Snapshot) {
  const detail = detailOf(snapshot);
  if (!detail) {
    return null;
  }
  return (
    <Box key="failure" flexDirection="column" flexShrink={0} height={ROWS} overflow="hidden">
      <Text bold={true} color="error">
        {HEADING}
      </Text>
      <Box height={ROWS - 1} overflow="hidden">
        <Text color="error" wrap="wrap">
          {detail}
        </Text>
      </Box>
    </Box>
  );
}
