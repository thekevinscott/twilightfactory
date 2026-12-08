import { atom, read, update } from 'claude-code';
import type { EngineInterface } from 'claude-code';

import { PANE, resize, session } from './pane';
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
  const { ringed } = session;
  const open = await update($, expanded, all => (all.includes(epic) ? all.filter(n => n !== epic) : [...all, epic]));
  if (!open.includes(epic)) {
    await update($, closedShown, all => all.filter(n => n !== epic));
  }
  await resize($);
  // The pane's new height redraws it, which can leave the ring off the epic under load. A key sent during a slow
  // resize has moved the ring on, so it stays where that key put it.
  if (session.ringed !== ringed) {
    return;
  }
  await $.ui.focus({ requestId: PANE, key: `#${epic}` }).catch(() => undefined);
}

// Enter on the row under an expanded epic shows or hides its closed sub-issues (#1834).
export async function toggleClosed($: EngineInterface, epic: number) {
  await update($, closedShown, all => (all.includes(epic) ? all.filter(n => n !== epic) : [...all, epic]));
  await resize($);
  await $.ui.focus({ requestId: PANE, key: closedToggleKey(epic) }).catch(() => undefined);
}
