import {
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
  REVIEW,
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

export { hasPullRequest } from '../mod/hooks/pane-look.ts';

// tf's mod pane drawn from the loop's snapshot, as mod/hooks/status-row.tsx and issue-list.tsx draw it in the terminal
// (#2103), with the labels, icons and colours of the module they share (#2124).

// A theme name from the mod's Text props, as a class.
const tone = ({ color, dimColor } = {}) => [color ? `tone-${color}` : '', dimColor ? 'dim' : ''].filter(Boolean).join(' ');

export const span = (name, text, style) => `<span class="${[name, tone(style)].filter(Boolean).join(' ')}">${escapeHtml(text)}</span>`;

const lead = (emoji, dot, style = {}, dotTone = style) => span('emoji', emoji, style) + span('dot', dot, dotTone);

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
    `<span class="review-cell">${button('review', escapeHtml(REVIEW))}</span>`,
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

const issueRow = ({ issue, epic }, open, ring) => {
  const style = { dimColor: issue.state === 'closed' };
  const pr = pullRequestLabel(issue);
  const disclosureClass = ['plain', 'disclosure', tone(style)].filter(Boolean).join(' ');
  const disclosure = isEpicRow(issue, epic)
    ? `<button type="button" class="${disclosureClass}" data-epic="${issue.number}">${epicMark(open.has(issue.number))}</button>`
    : '<span class="disclosure"></span>';
  const note = issue.note ? span('note', `  ${issue.note}`, { dimColor: true }) : '';
  const key = `#${issue.number}`;
  const prKey = `${key}:pr`;
  const prClass = ['pr', tone(hasPullRequest(issue) ? style : { dimColor: Boolean(pr) })].filter(Boolean).join(' ');
  const prCell = `<span class="${prClass}${ringClass(ring, prKey)}" data-ring="${prKey}">${escapeHtml(pr)}</span>`;
  const rowClass = ['issue-row', epic === undefined ? '' : 'sub', tone(style)].filter(Boolean).join(' ');
  const title = span('title', row(issue), style);
  return [
    `<div class="${rowClass}${ringClass(ring, key)}" data-number="${issue.number}" data-ring="${key}" tabindex="0">`,
    disclosure,
    lead(issueEmoji(issue), issueDot(issue), style, issueDotStyle(issue, style)),
    epic === undefined ? '' : `<span class="indent">${SUB_INDENT}</span>`,
    `<span class="text">${title}${note}</span>`,
    prCell,
    '</div>',
  ].join('');
};

export const issueList = (snapshot, open, withClosed, ring) => {
  const rows = listRows(snapshot.issues ?? [], open, withClosed);
  if (rows.length === 0) {
    return '';
  }
  const header = `<div class="list-header"><span class="issue-header dim">${ISSUE_HEADER}</span><span class="pr-header dim">${PR_HEADER}</span></div>`;
  const body = rows.map(each => (each.toggle ? closedToggle(each.issue, withClosed.has(each.issue.number), ring) : issueRow(each, open, ring)));
  return `<hr class="rule" />${header}${body.join('')}`;
};
