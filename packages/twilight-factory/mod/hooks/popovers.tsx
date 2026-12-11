import type { Register } from 'claude-code';

import { MENU, MENU_ROWS } from './menu';
import type { Render$, Ui } from './pane';
import { scheduledKeys, scheduledPopover } from './scheduled';
import { settingsKeys, settingsPopover } from './settings';
import { statusMenu } from './status-row';

// The status menu, the settings or the scheduled agents, drawn last over the list, with their keys in order and the rows they cover.
export async function popovers($: Render$, ui: Ui, columns: number) {
  const menu = await statusMenu($, ui);
  if (menu) {
    return { element: menu, keys: [...MENU], rows: MENU_ROWS, modal: [] as string[] };
  }
  const shown = (await settingsPopover($, ui, columns)) ?? (await scheduledPopover($, ui, columns));
  return shown && { ...shown, modal: shown.keys };
}

// Escape closes the settings or the scheduled agents; the status menu's is registered on its own (menuEscape).
export function popoverKeys(on: Parameters<Register>[0]) {
  settingsKeys(on);
  scheduledKeys(on);
}
