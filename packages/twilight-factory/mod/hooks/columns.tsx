import type { Ui } from './pane';

// Every row leads with an epic's disclosure cell, its emoji, then a dot, each in a column of its own, so the text starts
// in one column (#961, #980).
// The cell after the emoji stays blank: Claude Code moves past it, so the dot lands in its column even where the
// terminal draws the emoji narrower (#697).
export const DISCLOSURE_CELLS = 2;
const EMOJI_CELLS = 3;
const DOT_CELLS = 2;
export const LEAD_CELLS = DISCLOSURE_CELLS + EMOJI_CELLS + DOT_CELLS;

export const FULL = '●';
export const EMPTY = '◯';

export interface Style {
  color?: string;
  dimColor?: boolean;
}

export function lead({ Box, Text }: Ui, emoji: string, dot: string, style: Style = {}, dotStyle: Style = style) {
  return (
    <Box flexDirection="row" flexShrink={0}>
      <Box width={EMOJI_CELLS} flexShrink={0}>
        {emoji ? <Text {...style}>{emoji}</Text> : null}
      </Box>
      <Box width={DOT_CELLS} flexShrink={0}>
        <Text {...dotStyle}>{dot}</Text>
      </Box>
    </Box>
  );
}
