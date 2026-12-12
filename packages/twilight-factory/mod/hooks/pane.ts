import { atom, read, update } from 'claude-code';
import type { EngineInterface, Hook } from 'claude-code';

import { FADE_MS, HOLD_MS } from './fade';
import { wanted } from './format';
import { owns } from './live-marks';
import { MENU_ROWS } from './menu';
import { liveAgents } from './running';
import { treeRows } from './pane-look';
import type { TreeRow } from './pane-look';
import { closedToggleKey, rowOf } from './table';
import type { Fading, Opened, Review, RunMenu, Running, ScheduledView, SearchView, SettingsView, Snapshot } from '../types';

// The pane's state, shared by the features that draw into it.

export const PANE = 'tf';
export const TITLE = 'twilight factory';

export type Render$ = Parameters<Hook<'ui.render'>>[0];
export type Ui = ReturnType<Render$['ui']['resolve']>;

export const snapshot = atom({ plugin: 'tf', key: 'snapshot' } as const, { issues: [] } as Snapshot, { shape: 'snapshot-2' });

export const opened = atom({ plugin: 'tf', key: 'opened' } as const, { number: 0 } as Opened, { shape: 'opened-1' });

export const review = atom({ plugin: 'tf', key: 'review' } as const, { open: false, url: '' } as Review, { shape: 'review-1' });

export const fading = atom({ plugin: 'tf', key: 'fading' } as const, { now: 0, issues: [] } as Fading, { shape: 'fading-1' });

export const menu = atom({ plugin: 'tf', key: 'menu' } as const, { open: false } as RunMenu, { shape: 'menu-1' });

export const settings = atom({ plugin: 'tf', key: 'settings' } as const, { open: false } as SettingsView, { shape: 'settings-1' });

// The settings popover: a border above and below, the Esc hint, then a row per setting, or one saying there are none.
export const settingsRows = ({ values }: SettingsView) => 3 + Math.max(1, Object.keys(values ?? {}).length);

export const scheduled = atom({ plugin: 'tf', key: 'scheduled' } as const, { open: false } as ScheduledView, { shape: 'scheduled-1' });

// The robot button's popover: a border above and below, the Esc hint, then a row per agent, or one saying there are none.
export const scheduledRows = ({ agents: listed }: ScheduledView) => 3 + Math.max(1, listed?.length ?? 0);

export const search = atom({ plugin: 'tf', key: 'search' } as const, { open: false, text: '' } as SearchView, { shape: 'search-1' });

export const agents = atom({ plugin: 'tf', key: 'agents' } as const, [] as Running[], { shape: 'agents-2' });

// The epics whose sub-issues the list shows, by number.
export const expanded = atom({ plugin: 'tf', key: 'expanded' } as const, [] as number[], { shape: 'expanded-1' });

// The expanded epics whose closed sub-issues the list shows too. Collapsing an epic drops it (#1834).
export const closedShown = atom({ plugin: 'tf', key: 'closedShown' } as const, [] as number[], { shape: 'closed-shown-1' });

export const treeRowKey = ({ issue, toggle }: TreeRow) => (toggle ? closedToggleKey(issue.number) : `#${issue.number}`);

export const session = {
  // The repository's main checkout, where the mod's commands run.
  cwd: undefined as string | undefined,
  // Re-opening an open pane sets its rows anew; a pane the person closed stays closed.
  paneRows: 0,
  // The pane's fade timings, read once a session starts.
  hold: HOLD_MS,
  duration: FADE_MS,
  // A spinner frame pinned by TF_SPIN_FRAME, so specs read the same row on every draw.
  spinFrame: undefined as number | undefined,
  // The list's rows, top to bottom, by key, drawn or scrolled out: j, k, g and G walk them.
  rows: [] as string[],
  // The list draws only the rows that fit, from this one down, and scrolls to keep the ring among them (#1647).
  top: 0,
  // A row the ring moved to before it was drawn, focused once it is, and the cell the ring left for it.
  reveal: undefined as string | undefined,
  revealFrom: undefined as string | undefined,
  // The list's rows the pane draws now, by key.
  drawn: [] as string[],
  // The key event doesn't say which row holds the ring, so the focus hook, the key moves and a row's press record it.
  ringed: undefined as string | undefined,
  // How many times a key has moved the ring, so a move the engine makes on a redraw is told from the person's.
  keyMoves: 0,
  // Where the latest key move put the ring.
  keyRing: undefined as string | undefined,
  // The latest ring move a key asked focusForKey for.
  asked: undefined as object | undefined,
  // The ring's cell after a redraw moved it, drawn under a key of its own: a focus on that key waits for the frame
  // that brings it, so the engine can't take it on the frame before and then keep the ring at its index (#2079).
  moved: undefined as { key: string; as: string } | undefined,
  redraws: 0,
  // Whether the list draws the command bar under its rows.
  bar: false,
  // What the pane last drew over its list, and whether it drew the search field. Escape and the arrows decide from these,
  // since a $ read can spend a key's 50 ms on a loaded runner and send the key on to the prompt (#1977, #3369).
  over: undefined as 'review' | 'issue' | 'menu' | 'settings' | 'scheduled' | undefined,
  searching: false,
  // The rows and controls whose action is under way, by key (busy.ts).
  busy: new Set<string>(),
  // The agents tf asked for whose task is still on its way from GitHub, by name: the row shows them from the ask (#1334).
  starting: new Map<string, Running>(),
};

// The first row of `total` to draw in `room`, moved from `top` only as far as keeps row `at` drawn.
const listTop = (top: number, at: number, room: number, total: number) => {
  const kept = at < 0 ? top : Math.min(at, Math.max(top, at - room + 1));
  return Math.max(0, Math.min(kept, total - room));
};

// The pane's table, `lead` above the list's rows; the cells it draws, the list scrolled to keep the ring among them; and
// the cell ringCell moved the ring to, once it is drawn.
export function scrollList(rows: string[][], room: number, lead: string[]) {
  session.top = listTop(
    session.top,
    rows.findIndex(cells => cells.includes(session.ringed ?? '')),
    room,
    rows.length,
  );
  const listed = rows.slice(session.top, session.top + room).flat();
  const revealed = session.reveal !== undefined && listed.includes(session.reveal) ? session.reveal : undefined;
  if (revealed) {
    session.reveal = undefined;
  }
  return { table: lead.length > 0 ? [lead, ...rows] : rows, cells: [...lead, ...listed], revealed };
}

// The key a list cell is drawn under, and the cell an element drawn under that key is.
export const drawnKey = (key: string) => (session.moved?.key === key ? session.moved.as : key);
export const cellOf = (element: string | undefined) => (element !== undefined && session.moved?.as === element ? session.moved.key : element);

// What puts the ring back after a redraw, if anything. A list cell the redraw moved it off takes a new key, so the focus
// lands on the frame that moved it, not the one before (#2079). A key in the beat before it fires has moved the ring
// on, so it stays where that key put it.
export function ringAfter($: EngineInterface, followed: string | undefined, revealed: string | undefined, listed: string[]) {
  if (followed !== undefined && listed.includes(followed)) {
    session.redraws += 1;
    const moved = { key: followed, as: `${followed}~${session.redraws}` };
    session.moved = moved;
    return () => {
      if (session.moved === moved && session.ringed === followed) {
        void $.ui.focus({ requestId: PANE, key: moved.as }).catch(() => undefined);
      }
    };
  }
  const ring = followed ?? revealed;
  return ring === undefined ? undefined : () => void ringOnceDrawn($, ring, () => session.ringed === ring);
}

// The ring left the cell drawn under a key of its own, which is drawn under its own key again.
export function ringMoved(key: string | undefined) {
  if (session.moved && key !== session.moved.key) {
    session.moved = undefined;
  }
}

// Moves the ring for a key. A focus raised in the key's hook ends with its dispatch, which a loaded runner cuts when
// the hook misses its 50 ms: the move is abandoned and the key goes on, while the mod counted the ring moved. So a
// timer, which outlives the dispatch, moves it again then. Claude Code raises no ui.focus for that one, so the ring is
// recorded and the command bar redrawn here (#2946).
export function focusForKey($: EngineInterface, key: string, then?: () => void) {
  const asked = {};
  session.asked = asked;
  const moved = $.ui.focus({ requestId: PANE, key: drawnKey(key) }).catch((error: unknown) => ({ deny: String(error) }));
  $.clock.after(0, async () => {
    if ((await moved).deny === undefined) {
      then?.();
      return;
    }
    if (session.asked !== asked) {
      return;
    }
    const { deny } = await $.ui.focus({ requestId: PANE, key: drawnKey(key) }).catch((error: unknown) => ({ deny: String(error) }));
    if (deny === undefined && session.asked === asked) {
      session.ringed = key;
      $.ui.invalidate('ui.render');
    }
  });
}

const REVEAL_CHECK_MS = 50;

// Puts the ring on a list cell. One scrolled out of the list is drawn first, and the render rings it (#1647).
// The redraw asked in a key's hook ends with its dispatch, as a focus does, so a loaded runner that cuts the hook past
// 50 ms left the row undrawn and the ring where it was. A timer outlives the dispatch and asks again (#3487).
export function ringCell($: EngineInterface, key: string) {
  if (session.rows.indexOf(rowOf(key)) < 0 || session.drawn.includes(rowOf(key))) {
    focusForKey($, key);
    return;
  }
  session.revealFrom = session.ringed;
  session.ringed = key;
  session.reveal = key;
  $.ui.invalidate('ui.render');
  $.clock.after(REVEAL_CHECK_MS, () => {
    if (session.reveal === key) {
      $.ui.invalidate('ui.render');
    }
  });
}

// The revealed row still to ring once drawn, in keys `before` and `now` as drawn. Claude Code keeps the ring at its
// index on a redraw, so a list scrolled one row under it already rings it there, and a focus of its own would only draw
// again, past the next key's 50 ms on a loaded runner (#2434).
export function toReveal(before: string[], now: string[], revealed: string | undefined) {
  const at = session.revealFrom === undefined ? -1 : before.indexOf(session.revealFrom);
  return revealed !== undefined && at >= 0 && now.indexOf(revealed) === at ? undefined : revealed;
}

const RING_TRIES = 20;
const RING_RETRY_MS = 100;

// Puts the ring on `key` once a redraw has landed. Under load the engine's own move on that redraw comes first and
// denies ours, so a denied ring is tried again while `keep` holds: a key sent meanwhile has moved the ring on (#2026).
// A key sent while our focus waits for its frame can land first, and ours then pulls the ring back off the key's row, so
// the ring goes back where the key put it (#3682).
export async function ringOnceDrawn($: EngineInterface, key: string, keep: () => boolean) {
  for (let tries = 0; tries < RING_TRIES && keep(); tries += 1) {
    const { keyMoves } = session;
    const { deny } = await $.ui.focus({ requestId: PANE, key: drawnKey(key) }).catch((error: unknown) => ({ deny: String(error) }));
    if (deny === undefined && session.keyMoves !== keyMoves && session.keyRing !== undefined) {
      focusForKey($, session.keyRing);
      return;
    }
    if (deny === undefined && session.ringed === key) {
      return;
    }
    await $.clock.sleep(RING_RETRY_MS);
  }
}

export async function refreshAgents($: EngineInterface) {
  const listed = await liveAgents($);
  const live = [...listed, ...[...session.starting.values()].filter(({ description }) => listed.every(agent => agent.description !== description))];
  if (JSON.stringify(live) !== JSON.stringify(await read($, agents))) {
    await update($, agents, () => live);
  }
}

export async function markStarting($: EngineInterface, agent: Running) {
  session.starting.set(agent.description, agent);
  await refreshAgents($);
  $.ui.invalidate('ui.render');
}

export async function clearStarting($: EngineInterface, name: string) {
  session.starting.delete(name);
  await refreshAgents($);
  $.ui.invalidate('ui.render');
}

// Rows the list or the issue view draws beyond what wanted counts: expanded sub-issues and their toggles, fading rows, the command bar, the issue's agent, and room
// under the status row for the open menu, settings or scheduled agents, which float over the list (#950, #1004).
async function extraRows($: EngineInterface, number: number) {
  if (number === 0) {
    const shown = await read($, snapshot);
    const subs = treeRows(shown.issues, await read($, expanded), await read($, closedShown)).length - shown.issues.length;
    const faded = (await read($, fading)).issues.filter(({ issue }) => shown.issues.every(({ number: open }) => open !== issue.number)).length;
    // wanted counts the rule and header rows only with open issues listed; fading rows draw under them too.
    const header = shown.issues.length === 0 && faded > 0 ? 2 : 0;
    const extra = subs + faded + header + (session.bar ? 1 : 0) + Number((await read($, search)).open);
    const rows = wanted(shown, { number: 0 }) + extra;
    const shownSettings = await read($, settings);
    const shownScheduled = await read($, scheduled);
    const popover = Math.max(
      (await read($, menu)).open ? MENU_ROWS : 0,
      shownSettings.open ? settingsRows(shownSettings) : 0,
      shownScheduled.open ? scheduledRows(shownScheduled) : 0,
    );
    return extra + (popover > 0 ? Math.max(0, 1 + popover - rows) : 0);
  }
  return (await $.agent.list()).some(owns(number)) ? 1 : 0;
}

let resizes = 0;

export async function resize($: EngineInterface) {
  resizes += 1;
  const mine = resizes;
  const shownIssue = await read($, opened);
  // The review is one row: back, copy link and the URL.
  const next = (await read($, review)).open ? 1 : wanted(await read($, snapshot), shownIssue) + (await extraRows($, shownIssue.number));
  const panes = await $.ui.panes();
  // A refresh's resize that read before a key's change must not land after it and shrink the pane back (#2810).
  if (mine !== resizes || next === session.paneRows || panes.every(pane => pane.id !== PANE)) {
    return;
  }
  session.paneRows = next;
  await $.ui.open({ id: PANE, title: TITLE, rows: session.paneRows });
}
