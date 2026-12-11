import { atom, read, update } from 'claude-code';
import type { EngineInterface } from 'claude-code';

import { PANE, resize, ringOnceDrawn, session } from './pane';
import { closedToggleKey } from './table';
import type { Issue } from '../types';

const expanded = atom({ plugin: 'tf', key: 'expanded' } as const, [] as number[], { shape: 'expanded-1' });
const closedShown = atom({ plugin: 'tf', key: 'closedShown' } as const, [] as number[], { shape: 'closed-shown-1' });

// The epic on the row `ringed`, if it is a top-level row with sub-issues: sub-issues are never expanded in turn.
export const epicAt = (issues: Issue[], ringed: string | undefined) =>
  issues.find(issue => `#${issue.number}` === ringed && (issue.subIssues?.length ?? 0) > 0)?.number;

export async function isExpanded($: EngineInterface, epic: number) {
  return (await read($, expanded)).includes(epic);
}

// e on an epic's row, or a click on the bar's e, opens or closes its sub-issues (#1030).
export async function toggleEpic($: EngineInterface, epic: number) {
  const { keyMoves } = session;
  const open = await update($, expanded, all => (all.includes(epic) ? all.filter(n => n !== epic) : [...all, epic]));
  if (!open.includes(epic)) {
    await update($, closedShown, all => all.filter(n => n !== epic));
  }
  await resize($);
  void ringOnceDrawn($, `#${epic}`, () => session.keyMoves === keyMoves);
}

// Enter on the row under an expanded epic shows or hides its closed sub-issues (#1834).
export async function toggleClosed($: EngineInterface, epic: number) {
  await update($, closedShown, all => (all.includes(epic) ? all.filter(n => n !== epic) : [...all, epic]));
  await resize($);
  await $.ui.focus({ requestId: PANE, key: closedToggleKey(epic) }).catch(() => undefined);
}

// e and Enter ask here, and the session's own hooks toggle. A key's hook that runs past its 50 ms has Claude Code cut off
// the work it started, so the list could open while the pane never grew for it (#2092, #3191).
const asked: { epic: number; closed: boolean }[] = [];
let wake: (() => void) | undefined;

export function askToggle(epic: number, { closed = false } = {}) {
  asked.push({ epic, closed });
  wake?.();
}

const nextAsk = () =>
  new Promise<void>(resolve => {
    wake = resolve;
    if (asked.length > 0) {
      resolve();
    }
  });

// Run from session.start for the session's life. In order, so e pressed twice opens and closes.
export async function serveToggles($: EngineInterface) {
  await nextAsk();
  for (let ask = asked.shift(); ask; ask = asked.shift()) {
    await (ask.closed ? toggleClosed($, ask.epic) : toggleEpic($, ask.epic)).catch(() => undefined);
  }
  void serveToggles($);
}
