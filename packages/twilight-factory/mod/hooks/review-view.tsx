import type { ElementTable } from 'claude-code';

import { BACK } from './format';

const STARTING = 'starting the review site…';

// Drawn reversed, so the URL sits right of back and the ring starts on back.
export const reviewView = ({ Box, Button, Text }: ElementTable, url: string, back: () => void) => (
  <Box flexDirection="row-reverse" justifyContent="flex-end" gap={4}>
    <Text dimColor={!url}>{url || STARTING}</Text>
    <Button key="back" plain={true} autoFocus={true} onPress={back}>
      <Text dimColor={true}>{BACK}</Text>
    </Button>
  </Box>
);
