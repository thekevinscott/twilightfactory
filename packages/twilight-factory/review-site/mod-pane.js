import { escapeHtml } from '/html.js';
import { fadeColor, spinFrame } from '/pane-motion.js';

// tf's mod pane drawn from the loop's snapshot, as mod/hooks/status-row.tsx, issue-list.tsx and columns.tsx draw it in
// the terminal (#2103). The mod's helpers import Claude Code's engine, so the labels are kept here in step with them.

const FULL = '●';
const EMPTY = '◯';
const ROBOT = '🤖';
const AT_WORK = '🤖';
const SETTINGS_ICON = '⚙';
const REVIEW = 'review';
const SEPARATOR = ' · ';
const SUB_INDENT = '  ';

const STATUS_ICONS = {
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

const TONES = { green: '🟢', blue: '🔵', orange: '🟠', red: '🔴' };

const STALE_MS = 3 * 60_000;
const RESTART_MS = 60_000;
const PROGRESS_CHUNKS = 8;

const clock = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

const elapsed = ({ started, typical }) => {
  const seconds = (Date.now() - Date.parse(started ?? '')) / 1000;
  if (!(seconds >= 0)) {
    return '';
  }
  return typical && seconds < typical ? ` · ${clock(seconds)} / ~${clock(typical)}` : ` · ${clock(seconds)}`;
};

const label = main => {
  if (main.label !== undefined) {
    return [main.tone ? TONES[main.tone] : '', `${main.label}${main.running ? elapsed(main) : ''}`].filter(Boolean).join(' ');
  }
  const { state, running, fixing = [] } = main;
  if (state === 'STOP' && running) {
    return `🟢 tests running (${running})${elapsed(main)}`;
  }
  if (state === 'STOP' && fixing.length > 0) {
    return `🟠 fixing #${fixing.join(' #')}`;
  }
  if (state === 'STOP' && main.failing) {
    return '🔴 failing';
  }
  if (state === 'STOP') {
    return '🟢';
  }
  return state === 'GO' ? '🔵 tests due' : state;
};

const age = ms => (ms < 3_600_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.floor(ms / 3_600_000)}h`);

const ownWarnings = ({ warning, behind, builtAt }) => {
  const stale = Date.now() - Date.parse(builtAt ?? '');
  const old = stale >= STALE_MS ? [`stale: ${age(stale)} old`] : [];
  const lag = behind ? [`main is ${behind} commit${behind === 1 ? '' : 's'} behind origin/main`] : [];
  return [...old, ...lag, ...(warning ? [warning] : [])];
};

const status = snapshot => {
  const { main, error, restarting } = snapshot;
  const loop = restarting !== undefined && Date.now() - restarting < RESTART_MS ? ['tf restarting: its code changed'] : [];
  const state = error ?? [main ? label(main) : '⚪ checking', ...loop].join(' · ');
  const notes = snapshot.warnings?.map(({ text }) => text) ?? ownWarnings(snapshot);
  return [state, ...notes.map(text => `⚠ ${text}`)].join(' · ');
};

const statusParts = snapshot => {
  const text = status(snapshot);
  const icon = /^\p{Emoji_Presentation}/u.exec(text)?.[0] ?? '';
  return { icon, text: text.slice(icon.length).trimStart() };
};

const progressText = ({ done, total }) => {
  const filled = total > 0 ? Math.min(PROGRESS_CHUNKS, Math.floor((done * PROGRESS_CHUNKS) / total)) : 0;
  return `${'▰'.repeat(filled)}${'▱'.repeat(PROGRESS_CHUNKS - filled)} ${done}/${total}`;
};

// A theme name from the mod's Text props, as a class. A fading row's colour is drawn inline instead.
const tone = ({ color, dimColor } = {}) => [color && !color.startsWith('#') ? `tone-${color}` : '', dimColor ? 'dim' : ''].filter(Boolean).join(' ');

const fadeAttrs = ({ color, fade } = {}) => (fade === undefined ? '' : ` data-fade="${fade}" style="color: ${color}"`);

const span = (name, text, style, extra = '') =>
  `<span class="${[name, tone(style)].filter(Boolean).join(' ')}"${fadeAttrs(style)}${extra}>${escapeHtml(text)}</span>`;

const lead = (emoji, dot, style = {}, dotTone = style, spin = false) => span('emoji', emoji, style) + span('dot', dot, dotTone, spin ? ' data-spin' : '');

const statusDot = ({ main }, icon) => {
  if (main?.running) {
    return FULL;
  }
  return icon === '🟢' ? '' : EMPTY;
};

const statusDotStyle = ({ main, error }) => {
  if (error || main?.failing || (main?.fixing?.length ?? 0) > 0) {
    return { color: 'error' };
  }
  return main?.running ? { color: 'success' } : { dimColor: true };
};

const runProgress = ({ main }) => {
  const progress = main?.running ? main.progress : undefined;
  if (!progress) {
    return '';
  }
  const count = span('count', ` ${progressText(progress)}`);
  const [first = ''] = progress.failed;
  if (!first) {
    return count;
  }
  const failed = span('failed', `${progress.failed.length} failed`, { color: 'error' });
  return count + span('separator', SEPARATOR) + failed + span('failed-name', ` ${first}`);
};

const button = (action, inner, attributes = '') => `<button type="button" class="plain" data-action="${action}"${attributes}>${inner}</button>`;

const viewButton = (view, name, inner, opened) => button(view, inner, ` aria-label="${name}" aria-expanded="${opened === view}"`);

export const statusRow = (snapshot, opened) => {
  const parts = statusParts(snapshot);
  const icon = snapshot.main ? parts.icon : '';
  const release = snapshot.release ?? { due: false };
  const releaseLabel = release.due ? span('', 'release due', { color: 'warning' }) : span('', 'release', { dimColor: true });
  return [
    '<div class="status-row">',
    '<span class="state-cell"><span class="disclosure"></span>',
    lead(icon, statusDot(snapshot, icon), {}, statusDotStyle(snapshot)),
    button('status', span('state', parts.text || 'passing')),
    runProgress(snapshot),
    '</span>',
    `<span class="review-cell">${button('review', escapeHtml(REVIEW))}</span>`,
    '<span class="right-cell">',
    button('release', releaseLabel),
    viewButton('scheduled', 'scheduled agents', escapeHtml(ROBOT), opened),
    viewButton('settings', 'settings', span('', SETTINGS_ICON, { dimColor: true }), opened),
    '</span></div>',
  ].join('');
};

// The loop marks a row working only while its agent's process lives, so the row shows the robot and a spinning dot as
// the mod's row does for a live agent (#2123).
const working = issue => issue.state === 'open' && (issue.atWork === true || issue.status === 'WORKING');

const rowIcon = issue => {
  if (working(issue)) {
    return AT_WORK;
  }
  return (issue.status && STATUS_ICONS[issue.status]) ?? issue.icon ?? (issue.state === 'closed' ? '✓' : '');
};

const unclaimed = issue => issue.state === 'open' && !working(issue) && rowIcon(issue) === STATUS_ICONS.UNCLAIMED;

const inReview = issue => issue.state === 'open' && issue.status === 'PR';

const DOT_COLORS = {
  '🙋': { color: 'warning' },
  '❌': { color: 'error' },
  '🚀': { color: 'success' },
  [STATUS_ICONS.MERGED]: { color: 'success' },
  [STATUS_ICONS.CLOSED]: { dimColor: true },
};

const dotStyle = (issue, style) => {
  if (style.color) {
    return style;
  }
  if (working(issue)) {
    return { color: 'suggestion' };
  }
  if (unclaimed(issue) || inReview(issue)) {
    return { dimColor: true };
  }
  return DOT_COLORS[rowIcon(issue)] ?? style;
};

const hasPullRequest = issue => issue.state === 'open' && (issue.pullRequests?.length ?? 0) > 0;

const pullRequestLabel = issue => {
  if (issue.state === 'open' && issue.status === 'DELIVERING' && !hasPullRequest(issue)) {
    return 'delivering';
  }
  if (!hasPullRequest(issue)) {
    return '';
  }
  return issue.status === 'STUCK' ? `#${issue.pullRequests[0]} stuck` : `#${issue.pullRequests[0]}`;
};

const isEpicRow = (issue, epic) => epic === undefined && (issue.subIssues?.length ?? 0) > 0;

// The list's rows, top to bottom: an open epic's toggle for its closed sub-issues, then the sub-issues it shows.
export const treeRows = (issues, open, withClosed) =>
  [...issues]
    .sort((a, b) => b.number - a.number)
    .flatMap(issue => {
      const top = { issue, epic: undefined };
      if (!open.has(issue.number)) {
        return [top];
      }
      const subs = issue.subIssues ?? [];
      const closed = subs.filter(sub => sub.state === 'closed').length;
      const shown = withClosed.has(issue.number) ? subs : subs.filter(sub => sub.state !== 'closed');
      const toggle = closed > 0 ? [{ issue, epic: issue.number, toggle: true }] : [];
      return [top].concat(
        toggle,
        shown.map(sub => ({ issue: sub, epic: issue.number })),
      );
    });

const closedToggle = (epic, shown) => {
  const closed = (epic.subIssues ?? []).filter(sub => sub.state === 'closed').length;
  return [
    '<div class="toggle-row">',
    span('disclosure', ''),
    lead('', ''),
    `<span class="indent">${SUB_INDENT}</span>`,
    `<button type="button" class="plain closed-toggle dim" data-closed="${epic.number}">${shown ? 'hide' : 'show'} ${closed} closed</button>`,
    '</div>',
  ].join('');
};

const dotOf = (issue, now) => {
  if (working(issue)) {
    return spinFrame(now);
  }
  return unclaimed(issue) ? EMPTY : FULL;
};

const issueRow = ({ issue, epic }, open, fading, now) => {
  const start = fading.get(issue.number);
  const style = start === undefined ? { dimColor: issue.state === 'closed' } : { color: fadeColor(start, now), dimColor: false, fade: issue.number };
  const pr = pullRequestLabel(issue);
  const disclosureClass = ['plain', 'disclosure', tone(style)].filter(Boolean).join(' ');
  const disclosure = isEpicRow(issue, epic)
    ? `<button type="button" class="${disclosureClass}" data-epic="${issue.number}"${fadeAttrs(style)}>${open.has(issue.number) ? '▾' : '▸'}</button>`
    : '<span class="disclosure"></span>';
  const count = issue.progress ? ` (${issue.progress.done}/${issue.progress.total})` : '';
  const note = issue.note ? span('note', `  ${issue.note}`, { dimColor: true }) : '';
  const prCell = span('pr', pr, hasPullRequest(issue) ? style : { dimColor: Boolean(pr) });
  const title = span('title', `#${issue.number} ${issue.title}${count}`, style);
  return [
    `<div class="${['issue-row', epic === undefined ? '' : 'sub', start === undefined ? '' : 'fading', tone(style)].filter(Boolean).join(' ')}" data-number="${issue.number}">`,
    disclosure,
    lead(unclaimed(issue) ? '' : rowIcon(issue), dotOf(issue, now), style, dotStyle(issue, style), working(issue)),
    epic === undefined ? '' : `<span class="indent">${SUB_INDENT}</span>`,
    `<span class="text">${title}${note}</span>`,
    prCell,
    '</div>',
  ].join('');
};

// A closed row that is fading wins over a lagging read that still lists it open, and keeps its place newest first.
const listed = (issues, closed) => {
  const fadingNow = new Set(closed.map(({ issue }) => issue.number));
  return [...issues.filter(({ number }) => !fadingNow.has(number)), ...closed.map(({ issue }) => issue)];
};

export const issueList = (snapshot, open, withClosed, closed = [], now = Date.now()) => {
  const fading = new Map(closed.map(({ issue, start }) => [issue.number, start]));
  const rows = treeRows(listed(snapshot.issues ?? [], closed), open, withClosed);
  if (rows.length === 0) {
    return '';
  }
  const header = '<div class="list-header"><span class="issue-header dim">Issue</span><span class="pr-header dim">PR</span></div>';
  const body = rows.map(each => (each.toggle ? closedToggle(each.issue, withClosed.has(each.issue.number)) : issueRow(each, open, fading, now)));
  return `<hr class="rule" />${header}${body.join('')}`;
};
