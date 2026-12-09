import type { ElementTable, EngineInterface, UiPressArgument } from 'claude-code';

import { clearBusy, markBusy } from './busy';
import { FAILED, runOk } from './failure';
import { cliPath } from './format';
import { RUN_MENU, runLabel } from './pane-look';
import { refusal } from './session';

export const MENU = RUN_MENU;

// Drawn as a popover with a border: a row above and below its items.
export const MENU_ROWS = MENU.length + 2;

const label = (key: string) => ` ${runLabel(key)}`;
const width = Math.max(...MENU.map(key => label(key).length)) + 1;

// Each label is padded to the popover's width, so it paints over the row beneath.
export const menuItems = ({ Box, Button, Text }: ElementTable, choose: (e: UiPressArgument) => unknown) => (
  <Box position="absolute" top={1} left={0} flexDirection="column" borderStyle="round">
    {MENU.map(key => (
      <Button key={key} plain={true} onPress={choose}>
        <Text>{label(key).padEnd(width)}</Text>
      </Button>
    ))}
  </Box>
);

// Whether tf did it.
export async function runChoice($: EngineInterface, cwd: string | undefined, key: string) {
  const args = ['dispatch', key];
  const [done, undone] = [`started a ${key} run on main`, `start a ${key} run`];
  markBusy($, 'status');
  try {
    const refused = await refusal($, cwd, 'dispatch');
    if (refused) {
      $.ui.toast(`tf: couldn't ${undone}: ${FAILED[refused]}`);
      return false;
    }
    const failure = await runOk($, ['node', cliPath($.plugin.root), ...args], { cwd });
    $.ui.toast(failure ? `tf: couldn't ${undone}: ${FAILED[failure]}` : `tf: ${done}`);
    return !failure;
  } finally {
    clearBusy($, 'status');
  }
}
