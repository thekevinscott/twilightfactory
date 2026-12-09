import {
  AT_WORK,
  closedToggleText,
  epicMark,
  hasPullRequest,
  ISSUE_HEADER,
  isEpicRow,
  issueDot,
  issueDotStyle,
  issueEmoji,
  mainDot,
  mainDotStyle,
  PASSING,
  PR_HEADER,
  progressText,
  pullRequestLabel,
  ROBOT,
  releaseLabel,
  row,
  SEPARATOR,
  SETTINGS_ICON,
  SUB_INDENT,
  statusParts,
  treeRows,
} from '../mod/hooks/pane-look.ts';
import { escapeHtml } from '/html.js';
import { linkTo, repoUrl } from '/links.js';
import { fadeColor, spinFrame } from '/pane-motion.js';

export { hasPullRequest } from '../mod/hooks/pane-look.ts';

// tf's mod pane drawn from the loop's snapshot, as mod/hooks/status-row.tsx and issue-list.tsx draw it in the terminal
// (#2103), with the labels, icons and colours of the module they share (#2124).

// A theme name from the mod's Text props, as a class. A fading row's colour is drawn inline instead.
const tone = ({ color, dimColor } = {}) => [color && !color.startsWith('#') ? `tone-${color}` : '', dimColor ? 'dim' : ''].filter(Boolean).join(' ');

const fadeAttrs = ({ color, fade } = {}) => (fade === undefined ? '' : ` data-fade="${fade}" style="color: ${color}"`);

export const span = (name, text, style, extra = '') =>
  `<span class="${[name, tone(style)].filter(Boolean).join(' ')}"${fadeAttrs(style)}${extra}>${escapeHtml(text)}</span>`;

const lead = (emoji, dot, style = {}, dotTone = style, spin = false) => span('emoji', emoji, style) + span('dot', dot, dotTone, spin ? ' data-spin' : '');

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

const ringClass = (ring, key) => (ring === key ? ' ringed' : '');

const viewButton = (view, name, inner, opened) => button(view, inner, ` aria-label="${name}" aria-expanded="${opened === view}"`);

export const statusRow = (snapshot, opened, ring) => {
  const parts = statusParts(snapshot);
  const icon = snapshot.main ? parts.icon : '';
  const release = snapshot.release ?? { due: false };
  const { text: releaseText, style: releaseStyle } = releaseLabel(release);
  return [
    `<div class="status-row${ringClass(ring, 'status')}" data-ring="status">`,
    '<span class="state-cell"><span class="disclosure"></span>',
    lead(icon, mainDot(snapshot, icon), {}, mainDotStyle(snapshot)),
    button('status', span('state', parts.text || PASSING)),
    runProgress(snapshot),
    '</span>',
    '<span class="right-cell">',
    button('release', span('', releaseText, releaseStyle)),
    viewButton('scheduled', 'scheduled agents', escapeHtml(ROBOT), opened),
    viewButton('settings', 'settings', span('', SETTINGS_ICON, { dimColor: true }), opened),
    '</span></div>',
  ].join('');
};

// Newest first, as tf state lists them, with an open epic's toggle for its closed sub-issues and the sub-issues it shows.
export const listRows = (issues, open, withClosed) =>
  treeRows(
    [...issues].sort((a, b) => b.number - a.number),
    [...open],
    [...withClosed],
  );

const closedToggle = (epic, shown, ring) => {
  const key = `closed:${epic.number}`;
  return [
    `<div class="toggle-row${ringClass(ring, key)}" data-ring="${key}">`,
    span('disclosure', ''),
    lead('', ''),
    `<span class="indent">${SUB_INDENT}</span>`,
    `<button type="button" class="plain closed-toggle dim" data-closed="${epic.number}">${escapeHtml(closedToggleText(epic, shown))}</button>`,
    '</div>',
  ].join('');
};

// The site has no pull request page, so the cell links to it on GitHub.
const prCell = (snapshot, issue, style, ring, key) => {
  const prKey = `${key}:pr`;
  const text = pullRequestLabel(issue);
  const base = hasPullRequest(issue) ? repoUrl(snapshot, issue) : undefined;
  const inner = base ? linkTo(`${base}/pull/${issue.pullRequests[0]}`, escapeHtml(text)) : escapeHtml(text);
  const cellStyle = hasPullRequest(issue) ? style : { dimColor: Boolean(text) };
  return `<span class="${['pr', tone(cellStyle)].filter(Boolean).join(' ')}${ringClass(ring, prKey)}" data-ring="${prKey}">${inner}</span>`;
};

// The loop marks a row working only while its agent's process lives, so the row shows the robot and a spinning dot as
// the mod's row does for a live agent (#2123).
const working = issue => issue.state === 'open' && (issue.atWork === true || issue.status === 'WORKING');

const emojiOf = issue => (working(issue) ? AT_WORK : issueEmoji(issue));

const dotOf = (issue, now) => (working(issue) ? spinFrame(now) : issueDot(issue));

const dotStyle = (issue, style) => (working(issue) && !style.color ? { color: 'suggestion' } : issueDotStyle(issue, style));

const issueRow = (snapshot, { issue, epic }, open, ring, fading, now) => {
  const start = fading.get(issue.number);
  const style = start === undefined ? { dimColor: issue.state === 'closed' } : { color: fadeColor(start, now), dimColor: false, fade: issue.number };
  const disclosureClass = ['plain', 'disclosure', tone(style)].filter(Boolean).join(' ');
  const disclosure = isEpicRow(issue, epic)
    ? `<button type="button" class="${disclosureClass}" data-epic="${issue.number}"${fadeAttrs(style)}>${epicMark(open.has(issue.number))}</button>`
    : '<span class="disclosure"></span>';
  const note = issue.note ? span('note', `  ${issue.note}`, { dimColor: true }) : '';
  const key = `#${issue.number}`;
  const rowClass = ['issue-row', epic === undefined ? '' : 'sub', start === undefined ? '' : 'fading', tone(style)].filter(Boolean).join(' ');
  const title = span('title', row(issue), style);
  return [
    `<div class="${rowClass}${ringClass(ring, key)}" data-number="${issue.number}" data-ring="${key}" tabindex="0">`,
    disclosure,
    lead(emojiOf(issue), dotOf(issue, now), style, dotStyle(issue, style), working(issue)),
    epic === undefined ? '' : `<span class="indent">${SUB_INDENT}</span>`,
    `<span class="text">${title}${note}</span>`,
    prCell(snapshot, issue, style, ring, key),
    '</div>',
  ].join('');
};

// A closed row that is fading wins over a lagging read that still lists it open, and keeps its place newest first.
const listed = (issues, closed) => {
  const fadingNow = new Set(closed.map(({ issue }) => issue.number));
  return [...issues.filter(({ number }) => !fadingNow.has(number)), ...closed.map(({ issue }) => issue)];
};

export const issueList = (snapshot, open, withClosed, ring, closed = [], now = Date.now()) => {
  const fading = new Map(closed.map(({ issue, start }) => [issue.number, start]));
  const rows = listRows(listed(snapshot.issues ?? [], closed), open, withClosed);
  if (rows.length === 0) {
    return '';
  }
  const header = `<div class="list-header"><span class="issue-header dim">${ISSUE_HEADER}</span><span class="pr-header dim">${PR_HEADER}</span></div>`;
  const body = rows.map(each =>
    each.toggle ? closedToggle(each.issue, withClosed.has(each.issue.number), ring) : issueRow(snapshot, each, open, ring, fading, now),
  );
  return `<hr class="rule" />${header}${body.join('')}`;
};
