import type { Failure, Issue, Main, Release, RunProgress, Snapshot } from '../types';

// The pane's labels, icons and colour rules. The review site's browser copy of the pane imports this module too, so
// it may import no part of Claude Code's engine, nor anything that does (#2124).

export interface Style {
  color?: string;
  dimColor?: boolean;
  bold?: boolean;
}

export const FULL = '●';
export const EMPTY = '◯';
export const REVIEW = 'review';
export const ROBOT = '🤖';
export const SETTINGS_ICON = '⚙';
export const SEPARATOR = ' · ';
export const SUB_INDENT = ' '.repeat(2);
export const ISSUE_HEADER = 'Issue';
export const PR_HEADER = 'PR';
// A passing main reads only its icon, which sits outside the button, so the ring would have nothing to draw (#1068).
export const PASSING = 'passing';

export const FAILED: Record<Failure, string> = {
  crashed: 'crashed',
  'timed-out': 'timed out',
  refused: 'read-only: another session is active',
  denied: 'denied',
  'no-agent-type': 'no tf-worker agent type',
  unregistered: "couldn't register tf-worker",
  'hook-refused': 'a hook or permission rule refused it',
};

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

// Elapsed against the last green run's duration; job counts sit still and then jump, as the shards finish together (#1023).
const runElapsed = ({ started, typical }: Main) => {
  const elapsed = (Date.now() - Date.parse(started ?? '')) / 1000;
  if (!(elapsed >= 0)) {
    return '';
  }
  return typical && elapsed < typical ? ` · ${clock(elapsed)} / ~${clock(typical)}` : ` · ${clock(elapsed)}`;
};

export const TONES = { green: '🟢', blue: '🔵', orange: '🟠', red: '🔴' };

// A loop running code older than the mod's sends no label (#658).
const label = (main: Main) => {
  if (main.label !== undefined) {
    return [main.tone ? TONES[main.tone] : '', `${main.label}${main.running ? runElapsed(main) : ''}`].filter(Boolean).join(' ');
  }
  const { state, running, fixing = [] } = main;
  if (state === 'STOP' && running) {
    return `${TONES.green} tests running (${running})${runElapsed(main)}`;
  }
  if (state === 'STOP' && fixing.length > 0) {
    return `${TONES.orange} fixing #${fixing.join(' #')}`;
  }
  if (state === 'STOP' && main.failing) {
    return `${TONES.red} failing`;
  }
  if (state === 'STOP') {
    return TONES.green;
  }
  if (state === 'GO') {
    return `${TONES.blue} tests due`;
  }
  return state;
};

// tf's loop builds a snapshot each read, in seconds, and answers with its last one while a build is slow (#1231).
// One older than this means the loop is stuck (#1238).
export const STALE_MS = 3 * 60_000;

const age = (ms: number) => (ms < 3_600_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.floor(ms / 3_600_000)}h`);

// NaN for a snapshot with no build time.
export const snapshotAge = ({ builtAt }: Snapshot) => Date.now() - Date.parse(builtAt ?? '');

// A loop that exited on new code is back in seconds; past this its reads fail as any other (#1278).
export const RESTART_MS = 60_000;

export const restarting = ({ restarting: since }: Snapshot) => since !== undefined && Date.now() - since < RESTART_MS;

// A loop running code older than the mod's sends no warnings, so the mod works them out as it did (#658).
const ownWarnings = (snapshot: Snapshot) => {
  const { warning, behind } = snapshot;
  const stale = snapshotAge(snapshot);
  const old = stale >= STALE_MS ? [`stale: ${age(stale)} old`] : [];
  const lag = behind ? [`main is ${behind} commit${behind === 1 ? '' : 's'} behind origin/main`] : [];
  return [...old, ...lag, ...(warning ? [warning] : [])];
};

// The loop's warnings, read-only and stale included, come from tf's API (#1281). Restarting and a failed read are the
// mod's own: they show while the API doesn't answer.
export const status = (snapshot: Snapshot) => {
  const { main, error, failure } = snapshot;
  const loop = restarting(snapshot) ? ['tf restarting: its code changed'] : [];
  const state = (failure && `tf ${FAILED[failure]}`) ?? error ?? [main ? label(main) : '⚪ checking', ...loop].join(' · ');
  const notes = snapshot.warnings?.map(({ text }) => text) ?? ownWarnings(snapshot);
  return [state, ...notes.map(text => `⚠ ${text}`)].join(' · ');
};

// The status's leading emoji apart from its text, so the row can draw it in a box of its own (#719).
export const statusParts = (snapshot: Snapshot) => {
  const text = status(snapshot);
  const icon = /^\p{Emoji_Presentation}/u.exec(text)?.[0] ?? '';
  return { icon, text: text.slice(icon.length).trimStart() };
};

const PROGRESS_CHUNKS = 8;

// A running tests run's bar and count, e.g. `▰▰▰▱▱▱▱▱ 412/840`.
export const progressText = ({ done, total }: RunProgress) => {
  const filled = total > 0 ? Math.min(PROGRESS_CHUNKS, Math.floor((done * PROGRESS_CHUNKS) / total)) : 0;
  return `${'▰'.repeat(filled)}${'▱'.repeat(PROGRESS_CHUNKS - filled)} ${done}/${total}`;
};

// The status row's dot is full while tests run on main, and blank while it passes (#991).
export const mainDot = ({ main }: Snapshot, icon: string) => {
  if (main?.running) {
    return FULL;
  }
  return icon === TONES.green ? '' : EMPTY;
};

// Theme names, so the dot follows Claude Code's light and dark themes (#992).
export const mainDotStyle = ({ main, failure, error }: Snapshot): Style => {
  if (failure || error || main?.failing || (main?.fixing?.length ?? 0) > 0) {
    return { color: 'error' };
  }
  return main?.running ? { color: 'success' } : { dimColor: true };
};

export const releaseLabel = ({ due }: Release): { text: string; style: Style } =>
  due ? { text: 'release due', style: { bold: true, color: 'warning' } } : { text: 'release', style: { dimColor: true } };

// Each of the issue machine's row states as the pane draws it (issue-marks.ts). A loop older than the mod sends only
// the icon (#658).
export const STATUS_ICONS: Record<string, string> = {
  MERGED: '✅',
  CLOSED: '🚫',
  NEEDS_KEVIN: '🙋',
  WORKING: '🟡',
  CONFLICTED: '🩹',
  TESTING: '⏳',
  TESTS_FAILED: '❌',
  MERGING: '🚀',
  PR: '🏷️',
  DELIVERING: '📦',
  UNCLAIMED: '● ',
};

export const AT_WORK = ROBOT;
// An unclaimed issue an open issue blocks: it waits by design, not for pickup (#2165).
export const BLOCKED = '🚧';

const blocked = (issue: Issue) => issue.state === 'open' && issue.blocked === true;

export const rowIcon = (issue: Issue) => {
  if (issue.atWork) {
    return AT_WORK;
  }
  const icon = (issue.status && STATUS_ICONS[issue.status]) ?? issue.icon ?? (issue.state === 'closed' ? '✓' : '');
  return icon === STATUS_ICONS.UNCLAIMED && blocked(issue) ? BLOCKED : icon;
};

export const row = ({ number, title, progress }: Issue) => {
  const count = progress ? ` (${progress.done}/${progress.total})` : '';
  return `#${number} ${title}${count}`;
};

const unclaimed = (issue: Issue) => issue.state === 'open' && !issue.atWork && rowIcon(issue) === STATUS_ICONS.UNCLAIMED;
const waiting = (issue: Issue) => unclaimed(issue) || rowIcon(issue) === BLOCKED;

// An unclaimed issue shows no emoji and an empty dot (#961); a blocked one shows its emoji by the empty dot (#2165).
export const issueEmoji = (issue: Issue) => (unclaimed(issue) ? '' : rowIcon(issue));
export const issueDot = (issue: Issue) => (waiting(issue) ? EMPTY : FULL);

// By state, not glyph, so the dot stays dim when the icon changes (#1011).
const inReview = (issue: Issue) => issue.state === 'open' && issue.status === 'PR';

const DOT_COLORS: Record<string, Style> = {
  [STATUS_ICONS.NEEDS_KEVIN ?? '']: { color: 'warning' },
  [STATUS_ICONS.TESTS_FAILED ?? '']: { color: 'error' },
  [STATUS_ICONS.MERGING ?? '']: { color: 'success' },
  [STATUS_ICONS.MERGED ?? '']: { color: 'success' },
  [STATUS_ICONS.CLOSED ?? '']: { dimColor: true },
};

// A row's dot colour, given the row's own style; a fading row's colour wins.
export const issueDotStyle = (issue: Issue, style: Style): Style => {
  if (style.color) {
    return style;
  }
  if (waiting(issue) || inReview(issue)) {
    return { dimColor: true };
  }
  return DOT_COLORS[rowIcon(issue)] ?? style;
};

export const hasPullRequest = (issue: Issue) => issue.state === 'open' && (issue.pullRequests?.length ?? 0) > 0;

// Its agent finished with commits and tf is opening the pull request, so the row never shows neither (#1316).
export const isDelivering = (issue: Issue) => issue.state === 'open' && issue.status === 'DELIVERING' && !hasPullRequest(issue);

// The PR cell names the pull request Enter on it opens (#997), and says when GitHub keeps it blocked (#1274).
export const pullRequestLabel = (issue: Issue) => {
  if (isDelivering(issue)) {
    return 'delivering';
  }
  if (!hasPullRequest(issue)) {
    return '';
  }
  return issue.status === 'STUCK' ? `#${issue.pullRequests?.[0]} stuck` : `#${issue.pullRequests?.[0]}`;
};

// Only a top-level row opens: sub-issues are never expanded in turn.
export const isEpicRow = (issue: Issue, epic: number | undefined) => epic === undefined && (issue.subIssues?.length ?? 0) > 0;

// An epic's disclosure, open or shut.
export const epicMark = (open: boolean) => (open ? '▾' : '▸');

export const closedToggleText = (epic: Issue, shown: boolean) =>
  `${shown ? 'hide' : 'show'} ${(epic.subIssues ?? []).filter(sub => sub.state === 'closed').length} closed`;

export interface TreeRow {
  issue: Issue;
  // The row it sits under: its epic, or the issue that blocks it (#2170).
  epic: number | undefined;
  // The row that toggles the epic's closed sub-issues; `issue` is the epic.
  toggle?: true;
}

// An open issue sits under its lowest-numbered open blocker listed at the top level, so the row holds still between
// ticks. An epic keeps its own row, so it can still open.
const blockerOf = (issue: Issue, listed: Map<number, Issue>) =>
  issue.state === 'open' && !(issue.subIssues?.length ?? 0)
    ? [...(issue.blockedBy ?? [])].sort((a, b) => a - b).find(number => number !== issue.number && listed.has(number))
    : undefined;

// The head of the issue's chain of blockers, so no row sits two levels deep; an issue in a cycle keeps its own row.
const headOf = (issue: Issue, listed: Map<number, Issue>) => {
  const seen = new Set([issue.number]);
  let head = issue;
  for (let next = blockerOf(head, listed); next !== undefined; next = blockerOf(head, listed)) {
    if (seen.has(next)) {
      return issue;
    }
    seen.add(next);
    head = listed.get(next) ?? head;
  }
  return head;
};

const epicRows = (issue: Issue, open: number[], withClosed: number[]): TreeRow[] => {
  if (!open.includes(issue.number)) {
    return [];
  }
  const subs = issue.subIssues ?? [];
  const closed = subs.filter(sub => sub.state === 'closed').length;
  const shown = withClosed.includes(issue.number) ? subs : subs.filter(sub => sub.state !== 'closed');
  return [...(closed > 0 ? [{ issue, epic: issue.number, toggle: true as const }] : []), ...shown.map(sub => ({ issue: sub, epic: issue.number }))];
};

// Each issue, followed under an expanded epic by the row that toggles its closed sub-issues, when it has any, then its
// sub-issues, each carrying the number of the epic it sits under; then the issues it blocks.
export const treeRows = (issues: Issue[], open: number[], withClosed: number[]): TreeRow[] => {
  const listed = new Map(issues.map(issue => [issue.number, issue]));
  const heads = new Map(issues.map(issue => [issue.number, headOf(issue, listed).number]));
  const rows: TreeRow[] = [];
  for (const issue of issues) {
    if (heads.get(issue.number) !== issue.number) {
      continue;
    }
    const nested = issues.filter(each => each !== issue && heads.get(each.number) === issue.number);
    rows.push({ issue, epic: undefined }, ...epicRows(issue, open, withClosed), ...nested.map(each => ({ issue: each, epic: issue.number })));
  }
  return rows;
};

// The status row's menu: a plain run on main. Measured runs stay off it (#957).
export const RUN_MENU = ['plain'] as const;

export const runLabel = (key: string) => `trigger ${key} run`;
