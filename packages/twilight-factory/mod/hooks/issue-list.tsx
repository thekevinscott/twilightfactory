import { atom, read, update } from 'claude-code';
import type { EngineInterface, UiPressArgument } from 'claude-code';

import { DISCLOSURE_CELLS, EMPTY, FULL, LEAD_CELLS, lead } from './columns';
import type { Style } from './columns';
import { TICK_MS, hex, spinFrame } from './fade';
import { owns, startable } from './issue';
import { runJson } from './failure';
import { STATUS_ICONS, cliPath, row, rowIcon } from './format';
import { PANE, TITLE, cellOf, drawnKey, resize, session, treeRowKey, treeRows } from './pane';
import type { Render$, Ui } from './pane';
import { cellKeys, closedToggleKey, hasPullRequest, isEpicRow, prKey, pullRequestLabel } from './table';
import type { Fading, Issue, IssueDetail, Opened, Running, Snapshot, Tab } from '../types';

const agents = atom({ plugin: 'tf', key: 'agents' } as const, [] as Running[], { shape: 'agents-2' });
const fading = atom({ plugin: 'tf', key: 'fading' } as const, { now: 0, issues: [] } as Fading, { shape: 'fading-1' });
const opened = atom({ plugin: 'tf', key: 'opened' } as const, { number: 0 } as Opened, { shape: 'opened-1' });
const snapshot = atom({ plugin: 'tf', key: 'snapshot' } as const, { issues: [] } as Snapshot, { shape: 'snapshot-2' });

const SUB_INDENT = ' '.repeat(2);
const ISSUE_HEADER = 'Issue';
const PR_HEADER = 'PR';

let ticking: { cancel: () => void } | undefined;

async function tick($: EngineInterface) {
  const now = await $.clock.now();
  const before = (await read($, fading)).issues.length;
  const { issues } = await update($, fading, last => ({ now, issues: last.issues.filter(({ start }) => now - start < session.hold + session.duration) }));
  if (issues.length !== before) {
    await resize($);
  }
  if (issues.length === 0 && !(await spinning($))) {
    ticking?.cancel();
    ticking = undefined;
  }
}

function startTicking($: EngineInterface) {
  if (ticking === undefined) {
    ticking = $.clock.every(TICK_MS, () => void tick($));
  }
}

// A session that starts with rows still fading carries on fading them.
export async function resumeFading($: EngineInterface) {
  if ((await read($, fading)).issues.length > 0) {
    startTicking($);
  }
}

// The dot spins exactly while a live agent owns the issue or its pull request, whatever the row's emoji (#995).
const spins = (live: Running[]) => (issue: Issue) =>
  issue.state === 'open' && live.some(agent => [issue.number, ...(issue.pullRequests ?? [])].some(number => owns(number)(agent)));
const anySpins = (live: Running[], issues: Issue[]): boolean => issues.some(issue => spins(live)(issue) || anySpins(live, issue.subIssues ?? []));

// The clock runs while a dot spins, unless a spec pinned its frame.
async function spinning($: EngineInterface) {
  return session.spinFrame === undefined && (session.busy.size > 0 || anySpins(await read($, agents), (await read($, snapshot)).issues));
}

const unclaimed = (issue: Issue) => issue.state === 'open' && !issue.atWork && rowIcon(issue) === STATUS_ICONS.UNCLAIMED;

// An unclaimed issue shows no emoji and an empty dot; an agent at work spins the dot (#961).
const emojiOf = (issue: Issue) => (unclaimed(issue) ? '' : rowIcon(issue));
// A row whose x or a is under way spins its dot yellow until the action's toast (#1070).
const busy = (issue: Issue) => session.busy.has(`#${issue.number}`);
const dotOf = (issue: Issue, now: number, live: Running[]) => {
  if (busy(issue) || spins(live)(issue)) {
    return spinFrame(now, session.spinFrame);
  }
  return unclaimed(issue) ? EMPTY : FULL;
};

// By state, not glyph, so the dot stays dim when the icon changes (#1011).
const inReview = (issue: Issue) => issue.state === 'open' && issue.status === 'PR';

const FIXED = STATUS_ICONS.MERGED ?? '';
const NOT_PLANNED = STATUS_ICONS.CLOSED ?? '';

// Theme names, so the dot follows Claude Code's light and dark themes (#992).
const DOT_COLORS: Record<string, Style> = {
  '🙋': { color: 'warning' },
  '❌': { color: 'error' },
  '🚀': { color: 'success' },
  [FIXED]: { color: 'success' },
  [NOT_PLANNED]: { dimColor: true },
};
const dotStyle = (issue: Issue, style: Style, live: Running[]) => {
  if (busy(issue)) {
    return { color: 'warning' };
  }
  if (style.color) {
    return style;
  }
  if (spins(live)(issue)) {
    return { color: 'suggestion' };
  }
  if (unclaimed(issue) || inReview(issue)) {
    return { dimColor: true };
  }
  return DOT_COLORS[rowIcon(issue)] ?? style;
};

const gone = (previous: Issue[], current: Issue[], known: Set<number>) => {
  const still = new Set(current.map(({ number }) => number));
  return previous.filter(({ number }) => !(still.has(number) || known.has(number)));
};

// Read before the open list drops them, so a row never shows without its status. A failed read counts as fixed (#914).
export async function closedStatuses($: EngineInterface, previous: Issue[], current: Issue[]) {
  const known = new Set((await read($, fading)).issues.map(({ issue }) => issue.number));
  const statusOf = async ({ number }: Issue) => {
    const { value } = await runJson<IssueDetail>($, ['node', cliPath($.plugin.root), 'issue', String(number), '--json']);
    return [number, value?.stateReason === 'not_planned' ? 'CLOSED' : 'MERGED'] as const;
  };
  return new Map(await Promise.all(gone(previous, current, known).map(statusOf)));
}

// An issue that leaves the open list stays as a purple row, ✅ when fixed and 🚫 when closed without a fix, holds at full
// colour, then fades and goes. A lagging read of GitHub can list it open again meanwhile; its fading row wins until the fade ends (#715).
export async function trackClosed($: EngineInterface, previous: Issue[], current: Issue[], statuses: Map<number, string>) {
  const now = await $.clock.now();
  const { issues } = await update($, fading, last => {
    const left = gone(previous, current, new Set(last.issues.map(({ issue }) => issue.number)));
    const closed = left.map(({ atWork: _, ...issue }) => ({
      issue: { ...issue, state: 'closed' as const, status: statuses.get(issue.number) ?? 'MERGED' },
      start: now,
    }));
    return { now, issues: [...last.issues, ...closed] };
  });
  if (issues.length > 0) {
    startTicking($);
  }
}

// An open issue or sub-issue with one of this session's agents at work on it shows a robot (#659, #682).
// The mod starts each as `issue #N`.
const atWork =
  (live: Running[]) =>
  (issue: Issue): Issue => {
    const subIssues = issue.subIssues?.map(atWork(live));
    const marked = subIssues ? { ...issue, subIssues } : issue;
    return issue.state === 'open' && live.some(({ description }) => description === `issue #${issue.number}`) ? { ...marked, atWork: true as const } : marked;
  };

// Newest first, as tf state lists them, so a fading row keeps its place. A fading row wins over a lagging read that lists it open (#715).
const listed = (issues: Issue[], faded: Fading) => {
  const fadingNow = new Set(faded.issues.map(({ issue }) => issue.number));
  return [...issues.filter(({ number }) => !fadingNow.has(number)), ...faded.issues.map(({ issue }) => issue)].sort((a, b) => b.number - a.number);
};

// The focusable cells of each row of the list, top to bottom, drawn or scrolled out.
export const rowKeys = (shown: Snapshot, faded: Fading, open: number[], withClosed: number[]) =>
  treeRows(listed(shown.issues, faded), open, withClosed).map(each => (each.toggle ? [treeRowKey(each)] : cellKeys(each.issue)));

async function loadIssue($: EngineInterface, number: number) {
  const { value, failure } = await runJson<IssueDetail>($, ['node', cliPath($.plugin.root), 'issue', String(number), '--json']);
  const loaded: Opened = value ? { number, issue: value } : { number, failure };
  // The tabs draw before the detail loads (#1017), so a tab picked meanwhile stays picked.
  await update($, opened, last => (last.number === number ? { ...loaded, ...(last.tab ? { tab: last.tab } : {}) } : last));
  await resize($);
}

// An issue view that shows a tf crash reads again once tf answers, as it does mid-rebuild (#734).
export async function rereadCrashedIssue($: EngineInterface) {
  const { number, failure } = await read($, opened);
  if (number !== 0 && failure) {
    await loadIssue($, number);
  }
}

// Drills down into the issue, as tf's own pane does, until Escape.
export async function openIssue($: EngineInterface, picked: number, tab?: Tab) {
  await update($, opened, () => (tab ? { number: picked, tab } : { number: picked }));
  // The ring keeps its place in the pane, so it would land wherever the row's index falls in the issue view. It goes on
  // start agent, else on the issue's agent, else on Esc back.
  const running = await $.agent.list();
  const ringOn = (key: string) => $.ui.focus({ requestId: PANE, key });
  if (startable((await read($, snapshot)).issues, picked, running)) {
    await ringOn('start-agent');
  } else {
    await ringOn(running.some(owns(picked)) ? 'agent' : 'back');
  }
  await loadIssue($, picked);
}

function prCell(
  { Box, Button, Text }: Ui,
  issue: Issue,
  width: number,
  style: { color?: string; dimColor: boolean },
  pick: (press: UiPressArgument) => Promise<void>,
) {
  const label = pullRequestLabel(issue);
  return (
    <Box width={width} flexShrink={0}>
      {label && !hasPullRequest(issue) ? <Text dimColor={true}>{label}</Text> : null}
      {label && hasPullRequest(issue) ? (
        <Button key={drawnKey(prKey(issue.number))} plain={true} onPress={pick}>
          <Text {...style}>{label}</Text>
        </Button>
      ) : null}
    </Box>
  );
}

// The row under an expanded epic that shows or hides its closed sub-issues; Enter, taken in keys.ts, toggles it (#1834).
function closedToggle(
  { Box, Button, Text }: Ui,
  epic: Issue,
  shown: boolean,
  columns: number,
  first: boolean,
  pick: (press: UiPressArgument) => Promise<void>,
) {
  const closed = (epic.subIssues ?? []).filter(sub => sub.state === 'closed').length;
  const key = closedToggleKey(epic.number);
  return (
    <Box key={key} flexDirection="row" width={columns} height={1} overflow="hidden">
      <Box width={LEAD_CELLS} flexShrink={0} />
      <Text>{SUB_INDENT}</Text>
      <Button key={drawnKey(key)} plain={true} autoFocus={first || undefined} onPress={pick}>
        <Text dimColor={true}>{`${shown ? 'hide' : 'show'} ${closed} closed`}</Text>
      </Button>
    </Box>
  );
}

// A row's cells are Buttons: the issue keyed by its number and the pull request's number by table.ts, so ctrl+x tab,
// the arrows and a click reach them. An epic's disclosure is plain text, toggled by e (#1030). Enter, taken in keys.ts,
// acts on the cell; a click
// only puts the ring on it (#873). A click leaves the keys with the prompt, which denies the ring
// any move, so the press takes them for the pane first (#918).
export function issueRows(
  $: Render$,
  ui: Ui,
  shown: Snapshot,
  faded: Fading,
  open: number[],
  withClosed: number[],
  room: number,
  live: Running[],
  columns: number,
) {
  const { Box, Button, Text } = ui;
  // A click puts the ring on the row and raises no ui.focus, so Enter would open the row ringed before it (#969).
  const pick = async ({ element }: UiPressArgument) => {
    session.ringed = cellOf(element);
    await $.ui.open({ id: PANE, title: TITLE, rows: session.paneRows, focus: true }).catch(() => undefined);
    await $.ui.focus({ requestId: PANE, key: element }).catch(() => undefined);
  };
  const starts = new Map(faded.issues.map(({ issue, start }) => [issue.number, start]));
  const rows = listed(shown.issues.map(atWork(live)), faded);
  const color = (issue: Issue) => {
    const start = starts.get(issue.number);
    return start === undefined ? undefined : hex(Math.min(1, Math.max(0, 1 - (faded.now - start - session.hold) / session.duration)));
  };
  // The emoji and dot sit outside the button, so the focus ring paints only the text.
  const all = treeRows(rows, open, withClosed);
  session.rows = all.map(treeRowKey);
  const drawn = all.slice(session.top, session.top + room);
  session.drawn = drawn.map(treeRowKey);
  if ((session.busy.size > 0 || drawn.some(({ issue }) => spins(live)(issue))) && session.spinFrame === undefined) {
    startTicking($);
  }
  // As wide as the widest number shown, so every title ends in one column.
  const prCells = Math.max(0, ...drawn.filter(({ toggle }) => !toggle).map(({ issue }) => pullRequestLabel(issue).length));
  // Plain text, never a Button, so neither the ring nor the arrows land on it (#996).
  const header = (
    <Box key="header" flexDirection="row" width={columns} height={1} overflow="hidden">
      <Box width={LEAD_CELLS} flexShrink={0} />
      <Text dimColor={true}>{ISSUE_HEADER}</Text>
      <Box flexGrow={1} minWidth={1} />
      <Text dimColor={true}>{PR_HEADER}</Text>
    </Box>
  );
  const body = drawn.map(({ issue, epic, toggle }, index) => {
    if (toggle) {
      return closedToggle(ui, issue, withClosed.includes(issue.number), columns, index === 0, pick);
    }
    const style = { color: color(issue), dimColor: issue.state === 'closed' && !starts.has(issue.number) };
    return (
      <Box key={`#${issue.number}`} flexDirection="row" width={columns} height={1} overflow="hidden">
        <Box width={DISCLOSURE_CELLS} flexShrink={0}>
          {isEpicRow(issue, epic) ? <Text {...style}>{open.includes(issue.number) ? '▾' : '▸'}</Text> : null}
        </Box>
        {lead(ui, emojiOf(issue), dotOf(issue, faded.now, live), style, dotStyle(issue, style, live))}
        {epic === undefined ? null : <Text>{SUB_INDENT}</Text>}
        <Box flexShrink={1} overflow="hidden">
          <Button key={drawnKey(`#${issue.number}`)} plain={true} autoFocus={index === 0 || undefined} onPress={pick}>
            <Text {...style}>
              {row(issue)}
              {issue.note ? <Text dimColor={true}>{`  ${issue.note}`}</Text> : null}
            </Text>
          </Button>
        </Box>
        <Box flexGrow={1} minWidth={1} />
        {prCells > 0 ? prCell(ui, issue, prCells, style, pick) : null}
      </Box>
    );
  });
  const rule = (
    <Text key="rule" dimColor={true}>
      {'─'.repeat(Math.max(1, columns))}
    </Text>
  );
  return drawn.length > 0 ? [rule, header, ...body] : body;
}
