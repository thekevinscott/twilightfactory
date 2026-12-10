import type { ElementTable } from 'claude-code';

import { BACK } from './format';

const STARTING = 'starting the review site…';
const COPY = 'copy link';

export const REVIEW_ROW = ['back', 'copy'];

// The URL wraps in the pane's column, so a click opens only its first line, with no key: copy link copies it whole
// (#2736). The ring walks the row in its drawn order, and copy link shows before the URL does, so the ring tf puts on
// back stays there when the URL lands.
export const reviewView = ({ Box, Button, Text }: ElementTable, url: string, back: () => void, copy: () => void) => (
  <Box flexDirection="row" gap={4}>
    <Button key="back" plain={true} autoFocus={true} onPress={back}>
      <Text dimColor={true}>{BACK}</Text>
    </Button>
    <Button key="copy" plain={true} onPress={copy}>
      <Text dimColor={true}>{COPY}</Text>
    </Button>
    <Text dimColor={!url}>{url || STARTING}</Text>
  </Box>
);
