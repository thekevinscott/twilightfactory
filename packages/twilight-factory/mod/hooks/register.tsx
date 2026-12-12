// biome-ignore-all lint/style/noExcessiveLinesPerFile: over the limit on main since #1653; split it in its own change.
import { atom, read, update } from 'claude-code';
import type { Register, UiFocusInput } from 'claude-code';

import { agentEnded, agentRequest, followTranscripts } from './agent-requests';
import { agentRows } from './agent-row';
import { serveStarts } from './agents';
import { serveToggles } from './epics';
import { columnHeight } from './column-height';
import { commandBar, ringedCommands, sameBar } from './command-bar';
import { FADE_MS, HOLD_MS, envMs } from './fade';
import { readPane } from './pane-read';
import { failureRowCount, failureRows } from './failure-rows';
import { cliPath, wanted } from './format';
import { STALE_MS, restarting, snapshotAge } from './pane-look';
import { closedStatuses, issueRows, rereadCrashedIssue, resumeFading, rowKeys, trackClosed } from './issue-list';
import { backKeys, takeover } from './issue-view';
import { arrowKey, enterKey, rowActionKeys, upKey, vimKey } from './keys';
import { findHome } from './home';
import { originRepo, startLoop } from './loop';
import { followNotices } from './notices';
import { PANE, TITLE, cellOf, focusForKey, refreshAgents, resize, ringAfter, ringMoved, scrollList, session, toReveal } from './pane';
import { popoverKeys, popovers } from './popovers';
import { about } from './prompts';
import { SEARCH, searchField, searchKeys, searchOpen, searched } from './search';
import { MENU } from './menu';
import { isSpare, offInBackground } from './session';
import { keepShownReviewServed } from './review';
import { relayAgain, relayChat } from './session-chat';
import type { Arrow } from './table';
import { isSettingInput, settingsMove } from './settings';
import { STATUS_KEYS, askMenu, serveMenu, statusRow } from './status-row';
import { withPremise, workerGuard } from './worker-guard';
import type { Fading, Opened, Running, Snapshot } from '../types';

const agents = atom({ plugin: 'tf', key: 'agents' } as const, [] as Running[], { shape: 'agents-2' });
const expanded = atom({ plugin: 'tf', key: 'expanded' } as const, [] as number[], { shape: 'expanded-1' });
const closedShown = atom({ plugin: 'tf', key: 'closedShown' } as const, [] as number[], { shape: 'closed-shown-1' });
const fading = atom({ plugin: 'tf', key: 'fading' } as const, { now: 0, issues: [] } as Fading, { shape: 'fading-1' });
const opened = atom({ plugin: 'tf', key: 'opened' } as const, { number: 0 } as Opened, { shape: 'opened-1' });
const snapshot = atom({ plugin: 'tf', key: 'snapshot' } as const, { issues: [] } as Snapshot, { shape: 'snapshot-2' });

// A read that failed to list the issues closed none of them.
const readIssues = (value: Snapshot | undefined) => (value && !(value.error || value.issuesError) ? value.issues : undefined);

// The mod draws the state part of what `tf pane --json` reads. tf's loop is `tf run`, which the mod starts when none runs.
// The agents run here, as subagents of this session: tf's process starts none.
// The status row's menu starts a tests run on main, as tf's own does.
// tf's issue and pull request machines start and stop their agents here, as tf-worker subagents (#805).

const REFRESH_MS = 60_000;
const AGENTS_MS = 500;
// A loop back from a restart may miss its first read while it builds its first snapshot (#1309).
const RETRY_MS = 5000;
const REFOCUS_MS = 50;

// The rows the issue list may take in a pane body of `bodyRows`, less the status row, the rule and the headers.
// Sized to the terminal, a tall list overflowed the pane, which then scrolled itself under the keys and hid the bar (#2915).
// The bar counts only once drawn: before, the pane has not grown its row, and the list lost one it had room for.
const listRoom = (bodyRows: number, shown: Snapshot, searching: boolean, bar: boolean) =>
  Math.max(1, bodyRows - 3 - failureRowCount(shown) - Number(bar) - Number(searching));

// The review or an opened issue take the pane over until back, as tf's own take its window: a pane opened
// from a press here would open behind this one.
// Where an arrow moves the ring: within the settings or scheduled agents' popover while it is open, else on the status row or the list.
// Declared here, not in register, as Claude Code follows $ only into a function declared at the top of the file.
function arrow($: Parameters<typeof arrowKey>[0], modal: string[], drawn: string[], table: string[][], key: Arrow, row: string[] = []) {
  if (row.length > 0) {
    // tf rings back as the review opens, with no ui.focus to say so.
    const at = Math.max(0, row.indexOf(session.ringed ?? ''));
    const target = key === 'left' || key === 'right' ? row[at + (key === 'left' ? -1 : 1)] : undefined;
    if (target) {
      focusForKey($, target);
    }
    return target;
  }
  if (modal.length === 0) {
    return arrowKey($, drawn, table, session.ringed, key);
  }
  const target = settingsMove(modal, session.ringed, key);
  if (target && target !== session.ringed) {
    session.ringed = target;
    // The popover draws its ringed setting's name reversed, and a focus raised off a key draws nothing anew.
    focusForKey($, target, () => $.ui.invalidate('ui.render'));
  }
  return target;
}

export const register: Register = on => {
  // One refresh at a time: a slow one must not overlap the next tick, or it starts a second agent in a worktree.
  // A change during a refresh folds into one more after it, since that refresh may have read GitHub before it.
  let refreshing = false;
  let again: 'tick' | 'github' | undefined;
  // One journal follower per session, started once the repository is known.
  let journaling = false;
  // Set once session.start has run; /clear binds a new session with the atoms reset and raises no session.start (#927).
  let reread: (() => Promise<void>) | undefined;

  upKey(on);
  backKeys(on);
  popoverKeys(on);
  searchKeys(on);
  workerGuard(on);
  agentRows(on);

  on('session.start', async ($, e, next) => {
    if (await isSpare($).catch(() => false)) {
      return offInBackground($, () => next(e));
    }
    const home = await findHome($, e.cwd);
    session.cwd = home;
    void serveStarts($, home);
    void serveToggles($);
    void serveMenu($);
    const cli = cliPath($.plugin.root);
    const journal = (repo: string) => {
      if (journaling) {
        return;
      }
      journaling = true;
      // The next notice or read draws what a failed update missed.
      const mark = (change: Partial<Snapshot>) =>
        void update($, snapshot, last => ({ ...last, ...change }))
          .then(() => resize($))
          .catch(() => undefined);
      void followNotices($, repo, {
        onChange: () => void refresh('github'),
        onRestart: () => mark({ restarting: Date.now() }),
        onLine: line => void agentRequest($, home, line),
        onOutput: noticeDetail => mark({ noticeDetail }),
      }).catch(() => undefined);
    };
    session.hold = envMs(await $.env.get('TF_FADE_HOLD_MS'), HOLD_MS);
    session.duration = Number(await $.env.get('TF_FADE_MS')) || FADE_MS;
    const pinned = envMs(await $.env.get('TF_SPIN_FRAME'), -1);
    session.spinFrame = pinned < 0 ? undefined : pinned;
    // This session's Claude Code process, once the loop is started.
    let claude: string | undefined;
    let retrying = false;
    const loop = async () => {
      const repo = await originRepo($, home).catch(() => undefined);
      if (!repo) {
        return;
      }
      // From origin, not a state read, so a `tf state` that hangs can't keep agents from starting (#1218).
      journal(repo);
      claude = (await startLoop($, cli, home, repo)) ?? claude;
    };
    const timeoutMs = envMs(await $.env.get('TF_STATE_TIMEOUT_MS'), 0);
    const readGithub = async () => {
      // Named, so the answer says whether this session may write (#1281).
      const asking = claude ? ['--session', claude] : [];
      const { value, failure, detail } = await readPane<Snapshot>($, 'state', asking, timeoutMs ? { timeoutMs } : undefined);
      const { issues: previous } = await read($, snapshot);
      const listed = readIssues(value);
      const statuses = listed && (await closedStatuses($, previous, listed));
      // A failed read keeps the issues last shown, and while the loop restarts on new code it shows no failure (#1278).
      const failed = (last: Snapshot) => (restarting(last) ? last : { ...last, failure, failureDetail: detail });
      await update($, snapshot, last => (value ? { ...value, noticeDetail: last.noticeDetail } : failed(last)));
      if (statuses) {
        await trackClosed($, previous, listed, statuses);
      }
      await resize($);
      if (!(value || retrying)) {
        retrying = true;
        $.clock.after(RETRY_MS, () => {
          retrying = false;
          void refresh('tick');
        });
      }
    };
    // A tick reads GitHub only to retry a failed read or one half way to stale (#1238); changes come from the loop (#749).
    // Says whether it drew a state read.
    const refreshOnce = async (github: boolean) => {
      await loop().catch(() => undefined);
      const shown = await read($, snapshot);
      const reading = github || shown.failure || shown.error || shown.restarting !== undefined || snapshotAge(shown) >= STALE_MS / 2;
      if (reading) {
        await readGithub();
      }
      const after = await read($, snapshot);
      if (!(after.failure || after.error)) {
        await rereadCrashedIssue($).catch(() => undefined);
      }
      return Boolean(reading);
    };
    const refresh = async (reason: 'tick' | 'github') => {
      again = again === 'github' ? again : reason;
      if (refreshing) {
        return;
      }
      refreshing = true;
      let drewRead = false;
      try {
        while (again) {
          const github = again === 'github';
          again = undefined;
          drewRead = (await refreshOnce(github)) || drewRead;
        }
      } finally {
        refreshing = false;
      }
      // A spec waits on this, not a set time, before it checks what the pane drew (#3681).
      if (drewRead) {
        $.ui.log('tf: drew the newest state read', { to: 'debug' });
      }
    };
    await $.command.register({ name: 'twilightfactory', description: 'Show twilight factory: the state of main and the issues' });
    void $.ui.open({ id: PANE, title: TITLE });
    reread = () => refresh('github');
    void refresh('github');
    // GitHub's changes come from tf's loop (followNotices). The clock stands for the inputs no event reaches: the agents'
    // worktrees, git, and a loop that isn't running.
    $.clock.every(envMs(await $.env.get('TF_REFRESH_MS'), REFRESH_MS) || REFRESH_MS, () => void refresh('tick'));
    $.clock.every(AGENTS_MS, () => void refreshAgents($).catch(() => undefined));
    void followTranscripts($).catch(() => undefined);
    void relayChat($).catch(() => undefined);
    void keepShownReviewServed($).catch(() => undefined);
    await resumeFading($);
    return next(e);
  });

  on('session.load', async ($, e, next) => {
    const loaded = await next(e);
    if (loaded.id) {
      void reread?.();
      void relayAgain($).catch(() => undefined);
    }
    return loaded;
  });

  on('prompt.compose', async ($, e, next) => {
    const { sections } = await next(e);
    const { repo } = await read($, snapshot);
    return { sections: [...sections, { id: 'tf:about', text: about(repo), scope: 'session' as const }] };
  });

  on('command.run', { command: 'twilightfactory' }, async $ => {
    session.paneRows = wanted(await read($, snapshot), await read($, opened));
    await $.ui.open({ id: PANE, title: TITLE, rows: session.paneRows });
    return { text: 'tf pane opened' };
  });

  // The issue rows and the issue view's agent row follow agents as they start and stop.
  on('agent.spawn', async ($, e, next) => {
    const started = await next(e);
    void refreshAgents($).catch(() => undefined);
    $.ui.invalidate('ui.render');
    return started;
  });

  // tf's machines read a tf-worker's end from its state file (#805).
  on('turn.complete', async ($, e, next) => {
    const ended = await next(e);
    if (e.agentId) {
      await agentEnded($, e.agentId, e.reason === 'answer').catch(() => undefined);
    }
    return ended;
  });

  on('agent.report', async ($, e, next) => {
    const reported = await withPremise($, e, await next(e));
    $.ui.invalidate('ui.render');
    return reported;
  });

  // When what the pane draws changes, Claude Code keeps the ring at its index and raises no ui.focus (#693). A row
  // still drawn gets the ring back once that frame is drawn (#718, #2079); one gone is
  // followed to its index.
  let drawn: string[] = [];
  // The list's focusable cells, by row, as last drawn.
  let table: string[][] = [];
  // The open popover's keys, as last drawn; empty while it is closed.
  let modal: string[] = [];
  // The review's buttons, as last drawn; empty while it is closed.
  let reviewRow: string[] = [];
  // Whether the pane draws the list, not the review or an opened issue, as last drawn.
  let listShown = false;
  // The snapshot the pane last drew from.
  let lastShown: Snapshot = { issues: [] };
  // The cell the command bar was last drawn for.
  let barFor: string | undefined;
  // The issue the opened issue's start agent starts, as last drawn.
  let start: number | undefined;
  const shownForKeys = () => ({ listed: listShown && modal.length === 0, repo: lastShown.repo, issues: lastShown.issues, start });
  // The row to put the ring back on, if any.
  const follow = (keys: string[]) => {
    const at = session.ringed === undefined ? -1 : drawn.indexOf(session.ringed);
    drawn = keys;
    if (at < 0 || keys.length === 0 || session.ringed === undefined) {
      return;
    }
    const now = keys.indexOf(session.ringed);
    if (now < 0) {
      session.ringed = keys[Math.min(at, keys.length - 1)];
    }
    return now >= 0 && now !== at ? session.ringed : undefined;
  };
  // The command bar follows the ring, redrawn only when it would change, and once for all the moves made while a
  // render is in flight. Each redraw holds Claude Code's main thread, and on a loaded runner a key that lands during
  // one misses the 50 ms its hook has and goes to the prompt (#2434).
  let rendering = 0;
  let ringedWhileRendering = false;
  const barStale = () =>
    barFor !== session.ringed &&
    !(barFor !== undefined && drawn.includes(barFor) && drawn.includes(session.ringed ?? '') && sameBar(lastShown, barFor, session.ringed));
  // Whether the last render in flight ended with the bar behind the ring.
  const rendered = () => {
    rendering -= 1;
    if (rendering > 0 || !ringedWhileRendering) {
      return false;
    }
    ringedWhileRendering = false;
    return barStale();
  };
  // Up and Enter that reach Claude Code at once, as on a loaded runner, raise no ui.key: Claude Code moves the ring
  // itself, from the list's first row back onto ⚙, and the Enter opened the settings (#2855). That move rings the
  // status, as the pane's own Up does. So does that move behind an Up hook that answered late, which already recorded
  // the ring on the status, while that Up is still the latest key move (#3428).
  let upToStatus: number | undefined;
  const upFromList = (e: UiFocusInput) =>
    e.origin.kind === 'person' &&
    e.element === 'settings' &&
    modal.length === 0 &&
    ((table[0] ?? []).includes(session.ringed ?? '') || (session.ringed === 'status' && upToStatus === session.keyMoves));
  let focuses = 0;
  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const was = session.ringed;
    const landing = upFromList(e) ? { ...e, element: 'status' } : e;
    const ringing = cellOf(landing.element);
    focuses += 1;
    const [focus, keyMoves] = [focuses, session.keyMoves];
    session.ringed = ringing;
    ringMoved(ringing);
    const focused = await next(landing);
    // A move denied or abandoned left the ring where it was, as the engine's own move for a key that went on under load
    // (#2946). Only while no later move or key has since moved it: `was` is stale then, and putting it back left the
    // ring's record behind the ring on screen (#3038).
    if (focused.deny !== undefined && session.ringed === ringing && focus === focuses && keyMoves === session.keyMoves) {
      session.ringed = was;
    }
    if (rendering > 0) {
      ringedWhileRendering = true;
    } else if (barStale()) {
      $.ui.invalidate('ui.render');
    }
    return focused;
  });
  // The ring's own ui.focus can land after the next key under load, so a move records where it put the ring.
  const moved = (row: string | false | undefined) => {
    if (row) {
      session.ringed = row;
      session.keyRing = row;
      ringMoved(row);
      session.keyMoves += 1;
    }
    return Boolean(row);
  };
  // The pane never passes left or right on: Claude Code takes left to background the session, and the pane goes with it (#947).
  // In a settings input they move its cursor.
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'right' }, async ($, e, next) => {
    if ((modal.length > 0 && isSettingInput(session.ringed)) || session.ringed === SEARCH) {
      return next(e);
    }
    moved(arrow($, modal, drawn, table, 'right', reviewRow));
    return {};
  });
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'left' }, async ($, e, next) => {
    if ((modal.length > 0 && isSettingInput(session.ringed)) || session.ringed === SEARCH) {
      return next(e);
    }
    moved(arrow($, modal, drawn, table, 'left', reviewRow));
    return {};
  });
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'up' }, async ($, e, next) => {
    if (e.ctrl || e.meta || e.shift) {
      return next(e);
    }
    const fromList = (table[0] ?? []).includes(session.ringed ?? '');
    if (moved(arrow($, modal, drawn, table, 'up'))) {
      upToStatus = fromList && session.ringed === 'status' ? session.keyMoves : undefined;
      return {};
    }
    return modal.length > 0 ? {} : next(e);
  });
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'down' }, async ($, e, next) =>
    !(e.ctrl || e.meta || e.shift) && (moved(arrow($, modal, drawn, table, 'down')) || modal.length > 0) ? {} : next(e),
  );
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'return' }, async ($, e, next) => {
    if (e.ctrl || e.meta || e.shift) {
      return next(e);
    }
    // Taken here, not left to the button: Enter right behind the Up that rang the status reached whatever Claude Code
    // still had focused (#2782). With the menu open, its own items take Enter.
    if (session.ringed === 'status' && shownForKeys().listed && drawn.every(key => !(MENU as readonly string[]).includes(key))) {
      askMenu();
      return {};
    }
    return enterKey($, session.ringed, shownForKeys().listed) ? {} : next(e);
  });
  rowActionKeys(on, shownForKeys);
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'j' }, async ($, e, next) =>
    moved(!(e.ctrl || e.meta) && vimKey($, session.ringed, listShown && modal.length === 0, e)) ? {} : next(e),
  );
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'k' }, async ($, e, next) =>
    moved(!(e.ctrl || e.meta) && vimKey($, session.ringed, listShown && modal.length === 0, e)) ? {} : next(e),
  );
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'g' }, async ($, e, next) =>
    moved(!(e.ctrl || e.meta) && vimKey($, session.ringed, listShown && modal.length === 0, e)) ? {} : next(e),
  );
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'G' }, async ($, e, next) =>
    moved(!(e.ctrl || e.meta) && vimKey($, session.ringed, listShown && modal.length === 0, e)) ? {} : next(e),
  );

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    rendering += 1;
    try {
      const ui = $.ui.resolve(e);
      const shown = await read($, snapshot);
      lastShown = shown;
      const over = await takeover($, ui, shown, e.props.bodyColumns);
      listShown = !over;
      start = over?.start;
      reviewRow = over?.row ?? [];
      session.over = over?.kind;
      session.searching = false;
      if (over) {
        drawn = [];
        table = [];
        modal = [];
        return over.element;
      }
      const popover = await popovers($, ui, e.props.bodyColumns);
      modal = popover?.modal ?? [];
      session.over = popover?.kind;
      barFor = e.props.isFocused ? session.ringed : undefined;
      const open = await read($, expanded);
      const commands = await ringedCommands($, shown, barFor, open);
      const [live, withClosed, searching] = [await read($, agents), await read($, closedShown), await searchOpen($)];
      session.searching = searching;
      const room = listRoom(e.props.scroll.bodyRows, shown, searching, commands !== undefined);
      const { shown: listed, faded } = await searched($, shown, await read($, fading));
      const { table: keys, cells, revealed } = scrollList(rowKeys(listed, faded, open, withClosed), room, searching ? [SEARCH] : []);
      table = keys;
      const before = drawn;
      const now = [...STATUS_KEYS, ...cells, ...(popover?.keys ?? [])];
      const refocus = ringAfter(
        $,
        follow(now),
        toReveal(before, now, revealed),
        cells.filter(cell => cell !== SEARCH),
      );
      if (refocus) {
        $.clock.after(REFOCUS_MS, refocus);
      }
      const { Box } = ui;
      return (
        <Box flexDirection="column" flexGrow={1} minHeight={columnHeight(e.props.placement, e.props.scroll.bodyRows, popover?.rows)}>
          {statusRow($, ui, shown, e.props.bodyColumns, faded.now)}
          {await searchField($, ui)}
          {issueRows($, ui, listed, faded, open, withClosed, room, live, e.props.bodyColumns)}
          {failureRows(ui, shown)}
          <Box flexGrow={1} />
          {commandBar($, ui, commands)}
          {popover?.element}
        </Box>
      );
    } finally {
      if (rendered()) {
        $.ui.invalidate('ui.render');
      }
    }
  });
};
