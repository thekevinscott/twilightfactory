import { atom, read, update } from 'claude-code';
import type { EngineInterface, Register, UiPressArgument } from 'claude-code';

import { DISCLOSURE_CELLS, LEAD_CELLS, lead } from './columns';
import { spinFrame } from './fade';
import { cells, clip, fitTo } from './format';
import { MENU, menuItems, runChoice } from './menu';
import { PASSING, REVIEW, ROBOT, SEPARATOR, SETTINGS_ICON, mainDot, mainDotStyle, progressText, releaseLabel as idleRelease, statusParts } from './pane-look';
import type { Style } from './pane-look';
import { PANE, TITLE, resize, session } from './pane';
import type { Render$, Ui } from './pane';
import { cut } from './release';
import { kindOf } from './table';
import type { Arrow } from './table';
import { openReview } from './review';
import { openScheduled, scheduledOpen } from './scheduled';
import { openSettings, settingsOpen } from './settings';
import type { Opened, Release, Review, RunMenu, Snapshot } from '../types';

const menu = atom({ plugin: 'tf', key: 'menu' } as const, { open: false } as RunMenu, { shape: 'menu-1' });
const reviewView = atom({ plugin: 'tf', key: 'review' } as const, { open: false, url: '' } as Review, { shape: 'review-1' });
const opened = atom({ plugin: 'tf', key: 'opened' } as const, { number: 0 } as Opened, { shape: 'opened-1' });

const GAP = 2;

const statusDot = (shown: Snapshot, icon: string, now: number) => (session.busy.has('status') ? spinFrame(now, session.spinFrame) : mainDot(shown, icon));

const dotStyle = (shown: Snapshot): Style => (session.busy.has('status') ? { color: 'warning' } : mainDotStyle(shown));

const releaseLabel = (release: Release) => (session.busy.has('release') ? { text: 'releasing…', style: { color: 'warning' } } : idleRelease(release));

// A running tests run's bar and count after the state, then how many failed and the first failed name, cut to `room`.
const runProgress = ({ main }: Snapshot, room: number) => {
  const progress = main?.running ? main.progress : undefined;
  if (!progress) {
    return;
  }
  const count = ` ${progressText(progress)}`;
  const [first = ''] = progress.failed;
  if (!first) {
    return { count, cells: cells(count) };
  }
  const failed = `${progress.failed.length} failed`;
  const name = fitTo(` ${first}`, room - cells(count) - cells(SEPARATOR) - cells(failed));
  return { count, failed, name, cells: cells(count) + cells(SEPARATOR) + cells(failed) + cells(name) };
};

function progressTexts({ Text }: Ui, { count, failed, name }: NonNullable<ReturnType<typeof runProgress>>) {
  return [
    <Text key="count">{count}</Text>,
    ...(failed
      ? [
          <Text key="separator">{SEPARATOR}</Text>,
          <Text key="failed" color="error">
            {failed}
          </Text>,
        ]
      : []),
    ...(name ? [<Text key="name">{name}</Text>] : []),
  ];
}

// Status, review, release, scheduled agents and settings only, as tf's top row: issue agents show as a robot on their
// issue rows. Four columns: the state left, review centered in the pane, or pushed right of a long state, then
// release, the scheduled agents' robot (#1239) and settings right.
export function statusRow($: Render$, ui: Ui, shown: Snapshot, columns: number, now: number) {
  const { Box, Button, Text } = ui;
  const pressStatus = () => void toggleMenu($);
  const { release = { due: false } } = shown;
  const pressReview = () => void openReview($);
  const pressRelease = () => void cut($, release);
  const pressSettings = () => void openSettings($);
  const pressScheduled = () => void openScheduled($);
  const { text: releaseText, style: releaseStyle } = releaseLabel(release);
  const settingsCells = GAP + cells(ROBOT) + GAP + cells(SETTINGS_ICON);
  // The icon and dot sit outside the button, as on the issue rows.
  const parts = statusParts(shown);
  // No emoji before tf's first state: the pane's first paint of a terminal-narrow emoji shifts the row a cell left, and
  // later redraws leave that paint's cells behind (#719).
  const icon = shown.main ? parts.icon : '';
  const stateLabel = parts.text;
  const fullState = stateLabel || PASSING;
  const dot = statusDot(shown, icon, now);
  const rest = GAP + cells(REVIEW) + GAP + cells(releaseText) + settingsCells;
  const progress = runProgress(shown, columns - LEAD_CELLS - cells(fullState) - rest);
  const progressCells = progress?.cells ?? 0;
  // A state too long beside the buttons is cut, so the gaps between them stay.
  const stateText = clip(fullState, columns - LEAD_CELLS - progressCells - rest);
  const stateCells = LEAD_CELLS + cells(stateText) + progressCells;
  // Centered right of the blank disclosure column, so it sits midway between the state's icon and release.
  const reviewGap = Math.max(GAP, Math.floor((columns - settingsCells - DISCLOSURE_CELLS - cells(REVIEW)) / 2) - (stateCells - DISCLOSURE_CELLS));
  return (
    <Box flexDirection="row" width={columns}>
      <Box flexDirection="row">
        <Box width={DISCLOSURE_CELLS} flexShrink={0} />
        {lead(ui, icon, dot, {}, dotStyle(shown))}
        <Button key="status" plain={true} onPress={pressStatus}>
          <Text>{stateText}</Text>
        </Button>
        {progress ? progressTexts(ui, progress) : null}
      </Box>
      <Box width={reviewGap} />
      <Button key="review" plain={true} onPress={pressReview}>
        <Text>{REVIEW}</Text>
      </Button>
      <Box flexGrow={1} minWidth={GAP} />
      <Button key="release" plain={true} onPress={pressRelease}>
        <Text {...releaseStyle}>{releaseText}</Text>
      </Button>
      <Box width={GAP} flexShrink={0} />
      <Button key="scheduled" plain={true} onPress={pressScheduled}>
        <Text>{ROBOT}</Text>
      </Button>
      <Box width={GAP} flexShrink={0} />
      <Button key="settings" plain={true} onPress={pressSettings}>
        <Text dimColor={true}>{SETTINGS_ICON}</Text>
      </Button>
    </Box>
  );
}

// The keys of what statusRow draws, in order.
export const STATUS_KEYS = ['status', 'review', 'release', 'scheduled', 'settings'];

const isItem = (row: string) => (MENU as readonly string[]).includes(row);

// Up and down walk the popover's items, up from the first to the status; left and right do nothing there.
function popoverMove(items: string[], ringed: string, key: Arrow) {
  const item = items.indexOf(ringed);
  if (key === 'up') {
    return items[item - 1] ?? 'status';
  }
  return key === 'down' ? (items[item + 1] ?? ringed) : undefined;
}

// Where an arrow moves the ring on or onto the status row or its popover, if it does, given the keys as drawn and the
// list's first row: the row is one stop for up and down, and left and right walk it (#954). Down lands on the first
// row's issue cell. The popover draws last, after the list (#950).
export function statusRowMove(drawn: string[], ringed: string | undefined, key: Arrow, first: string[] = []) {
  const end = drawn.indexOf('settings');
  if (end < 0 || ringed === undefined) {
    return;
  }
  const items = drawn.filter(isItem);
  if (isItem(ringed)) {
    return popoverMove(items, ringed, key);
  }
  if (key === 'up' && first.includes(ringed)) {
    return 'status';
  }
  const at = drawn.slice(0, end + 1).indexOf(ringed);
  if (at < 0) {
    return;
  }
  // Taken, so Claude Code's own move doesn't carry the ring on to a PR cell (#1001).
  if (key === 'up') {
    return ringed;
  }
  // With no list below, taken too, or Claude Code's own move walks the row (#1081).
  if (key === 'down') {
    return items[0] ?? first.find(cell => kindOf(cell) === 'issue') ?? ringed;
  }
  if (key === 'left') {
    return drawn[at - 1];
  }
  return at < end ? drawn[at + 1] : undefined;
}

// Puts the ring on the row an arrow moved it to, if any.
export function focusRow($: EngineInterface, row: string | undefined) {
  if (row) {
    void $.ui.focus({ requestId: PANE, key: row }).catch(() => undefined);
  }
  return Boolean(row);
}

// An open menu takes the keys and rings its first item, as a click on an issue row does (#918, #951).
export async function toggleMenu($: EngineInterface, to?: boolean) {
  const { open } = await update($, menu, last => ({ open: to ?? !last.open }));
  await resize($);
  if (!open) {
    return;
  }
  await $.ui.open({ id: PANE, title: TITLE, rows: session.paneRows, focus: true }).catch(() => undefined);
  await $.ui.focus({ requestId: PANE, key: MENU[0] }).catch(() => undefined);
}

// Enter asks here, and the session's own hooks open the menu. A key's hook that runs past its 50 ms has Claude Code cut
// off the work it started, so under load the menu never opened (#2092, #3485).
let menuAsked = false;
let wakeMenu: (() => void) | undefined;

export function askMenu() {
  menuAsked = true;
  wakeMenu?.();
}

const nextMenuAsk = () =>
  new Promise<void>(resolve => {
    wakeMenu = resolve;
    if (menuAsked) {
      resolve();
    }
  });

// Run from session.start for the session's life.
export async function serveMenu($: EngineInterface) {
  await nextMenuAsk();
  menuAsked = false;
  await toggleMenu($, true).catch(() => undefined);
  void serveMenu($);
}

// The status row's menu, open until a pick or Escape: a popover over the rows below, which stay where they are (#950).
export async function statusMenu($: Render$, ui: Ui) {
  // The popover is the last thing drawn, so the ring goes back to the status rather than to the list's last row.
  const choose = async ({ element }: UiPressArgument) => {
    await closeMenu($);
    await runChoice($, session.cwd, element);
  };
  return (await read($, menu)).open ? menuItems(ui, choose) : null;
}

async function closeMenu($: EngineInterface) {
  await update($, menu, () => ({ open: false }));
  await resize($);
  await $.ui.focus({ requestId: PANE, key: 'status' }).catch(() => undefined);
}

// The menu stays open behind an issue or the review, where Escape belongs to them.
async function menuShown($: EngineInterface) {
  return (
    (await read($, menu)).open &&
    (await read($, opened)).number === 0 &&
    !(await read($, reviewView)).open &&
    !(await settingsOpen($)) &&
    !(await scheduledOpen($))
  );
}

// The key goes on unanswered after 50 ms, so closeMenu is not awaited.
export function menuEscape(on: Parameters<Register>[0]) {
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'escape' }, async ($, e, next) => {
    if (!(await menuShown($))) {
      return next(e);
    }
    void closeMenu($);
    return {};
  });
}
