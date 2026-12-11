import type { Register } from 'claude-code';

import { MENU, MENU_ROWS } from './menu';
import type { Render$, Ui } from './pane';
import { scheduledKeys, scheduledPopover } from './scheduled';
import { settingsKeys, settingsPopover } from './settings';
import { menuEscape, statusMenu } from './status-row';

// The status menu, the settings or the scheduled agents, drawn last over the list, with their keys in order and the rows they cover.
export async function popovers($: Render$, ui: Ui, columns: number) {
  const menu = await statusMenu($, ui);
  if (menu) {
    return { element: menu, keys: [...MENU], rows: MENU_ROWS, modal: [] as string[], kind: 'menu' as const };
  }
  const settings = await settingsPopover($, ui, columns);
  if (settings) {
    return { ...settings, modal: settings.keys, kind: 'settings' as const };
  }
  const scheduled = await scheduledPopover($, ui, columns);
  return scheduled && { ...scheduled, modal: scheduled.keys, kind: 'scheduled' as const };
}

// Escape closes whichever is open.
export function popoverKeys(on: Parameters<Register>[0]) {
  menuEscape(on);
  settingsKeys(on);
  scheduledKeys(on);
}
