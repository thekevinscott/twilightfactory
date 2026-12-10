import type { ElementTable } from 'claude-code';

import { BACK } from './format';

const STARTING = 'starting the review site…';
const COPY = 'copy link';

// Drawn reversed, so the URL sits right of back and the ring starts on back. The URL wraps in the pane's column, so a
// click opens only its first line, with no key: copy link copies it whole (#2736). It shows before the URL does, so
// the row keeps its buttons when the URL lands and the ring stays on back.
export const reviewView = ({ Box, Button, Text }: ElementTable, url: string, back: () => void, copy: () => void) => (
  <Box flexDirection="row-reverse" justifyContent="flex-end" gap={4}>
    <Text dimColor={!url}>{url || STARTING}</Text>
    <Button key="copy" plain={true} onPress={copy}>
      <Text dimColor={true}>{COPY}</Text>
    </Button>
    <Button key="back" plain={true} autoFocus={true} onPress={back}>
      <Text dimColor={true}>{BACK}</Text>
    </Button>
  </Box>
);
