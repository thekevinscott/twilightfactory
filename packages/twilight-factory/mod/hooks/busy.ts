import type { EngineInterface } from 'claude-code';

import { session } from './pane';

// A key's action can take seconds before its toast (#1070), so its row or control shows it is under way on the next
// frame. Screen-only: kept in memory by the row's or control's key, never on disk.
export function markBusy($: EngineInterface, key: string) {
  session.busy.add(key);
  $.ui.invalidate('ui.render');
}

export function clearBusy($: EngineInterface, key: string) {
  session.busy.delete(key);
  $.ui.invalidate('ui.render');
}
