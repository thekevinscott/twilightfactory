import { atom, read, update } from 'claude-code';
import type { EngineInterface, Register } from 'claude-code';

import { PANE, resize, session } from './pane';
import type { Ui } from './pane';
import { scheduledOpen } from './scheduled';
import { settingsOpen } from './settings';
import type { Fading, Issue, Opened, Review, SearchView, Snapshot } from '../types';

// A search field over the issue list, hidden until / opens it: typing narrows the list, Esc closes it (#1648).

export const SEARCH = 'search';

const LABEL = 'Search';

const opened = atom({ plugin: 'tf', key: 'opened' } as const, { number: 0 } as Opened, { shape: 'opened-1' });
const review = atom({ plugin: 'tf', key: 'review' } as const, { open: false, url: '' } as Review, { shape: 'review-1' });
const search = atom({ plugin: 'tf', key: 'search' } as const, { open: false, text: '' } as SearchView, { shape: 'search-1' });

const REFOCUS_MS = 50;

// Claude Code skips the pane's own ui.focus hook for a focus the mod raises off a key, so the ring is recorded here.
function refocus($: EngineInterface, key: string | undefined) {
  $.clock.after(REFOCUS_MS, () => {
    if (key === undefined) {
      return;
    }
    session.ringed = key;
    void $.ui
      .focus({ requestId: PANE, key })
      .then(() => $.ui.invalidate('ui.render'))
      .catch(() => undefined);
  });
}

async function listShown($: EngineInterface) {
  return (await read($, opened)).number === 0 && !(await read($, review)).open && !(await settingsOpen($)) && !(await scheduledOpen($));
}

async function openSearch($: EngineInterface) {
  await update($, search, last => ({ open: true, text: last.text }));
  await resize($);
  $.ui.invalidate('ui.render');
  refocus($, SEARCH);
}

async function closeSearch($: EngineInterface) {
  await update($, search, () => ({ open: false, text: '' }));
  await resize($);
  $.ui.invalidate('ui.render');
  // The list's rows are drawn anew once the field goes, so the ring waits for them.
  $.clock.after(REFOCUS_MS, () => refocus($, session.rows[0]));
}

async function setText($: EngineInterface, text: string) {
  await update($, search, last => ({ ...last, text }));
  $.ui.invalidate('ui.render');
}

// / opens the field, or puts the ring back on it; typed in the field it is text. Esc closes it and shows the full list.
export function searchKeys(on: Parameters<Register>[0]) {
  on('ui.key', { component: 'Pane', requestId: PANE, key: '/' }, async ($, e, next) => {
    if (e.ctrl || e.meta || session.ringed === SEARCH || !(await listShown($))) {
      return next(e);
    }
    void openSearch($);
    return {};
  });
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'escape' }, async ($, e, next) => {
    if (!((await read($, search)).open && (await listShown($)))) {
      return next(e);
    }
    void closeSearch($);
    return {};
  });
}

const matches =
  (text: string) =>
  (issue: Issue): boolean =>
    `#${issue.number} ${issue.title}`.toLowerCase().includes(text) || (issue.subIssues ?? []).some(matches(text));

// The snapshot and fading rows the list draws: only the issues whose number or title holds the text, or one of whose
// sub-issues does.
export async function searched($: EngineInterface, shown: Snapshot, faded: Fading) {
  const { open, text } = await read($, search);
  const needle = text.trim().toLowerCase();
  if (!open || needle === '') {
    return { shown, faded };
  }
  return {
    shown: { ...shown, issues: shown.issues.filter(matches(needle)) },
    faded: { ...faded, issues: faded.issues.filter(({ issue }) => matches(needle)(issue)) },
  };
}

export async function searchOpen($: EngineInterface) {
  return (await read($, search)).open;
}

// The field's row, under the status row. Claude Code marks a ringed Input only by its cursor, so its label is drawn
// here, reversed while ringed. Enter puts the ring on the first row left.
export async function searchField($: EngineInterface, { Box, Input, Text }: Ui) {
  const { open, text } = await read($, search);
  if (!open) {
    return null;
  }
  return (
    <Box key="search-row" flexDirection="row" height={1} overflow="hidden">
      <Text inverse={session.ringed === SEARCH}>{LABEL}</Text>
      <Text> </Text>
      <Input key={SEARCH} label="" value={text} submitLabel="go" onInput={value => void setText($, value)} onSubmit={() => refocus($, session.rows[0])} />
    </Box>
  );
}
