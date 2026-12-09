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
import { failureRows } from '/failure-rows.js';
import { linkTo, repoUrl } from '/links.js';
import { mountViews } from '/mod-pane-views.js';

// tf's mod pane drawn from the loop's snapshot, as mod/hooks/status-row.tsx and issue-list.tsx draw it in the terminal
// (#2103), with the labels, icons and colours of the module they share (#2124).

// A theme name from the mod's Text props, as a class.
const tone = ({ color, dimColor } = {}) => [color ? `tone-${color}` : '', dimColor ? 'dim' : ''].filter(Boolean).join(' ');

const span = (name, text, style) => `<span class="${[name, tone(style)].filter(Boolean).join(' ')}">${escapeHtml(text)}</span>`;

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

const viewButton = (view, name, inner, opened) => button(view, inner, ` aria-label="${name}" aria-expanded="${opened === view}"`);

export const statusRow = (snapshot, opened) => {
  const parts = statusParts(snapshot);
  const icon = snapshot.main ? parts.icon : '';
  const release = snapshot.release ?? { due: false };
  const { text: releaseText, style: releaseStyle } = releaseLabel(release);
  return [
    '<div class="status-row">',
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

const closedToggle = (epic, shown) =>
  [
    '<div class="toggle-row">',
    span('disclosure', ''),
    lead('', ''),
    `<span class="indent">${SUB_INDENT}</span>`,
    `<button type="button" class="plain closed-toggle dim" data-closed="${epic.number}">${escapeHtml(closedToggleText(epic, shown))}</button>`,
    '</div>',
  ].join('');

// The site has no pull request page, so the cell links to it on GitHub.
const prCell = (snapshot, issue, style) => {
  const text = pullRequestLabel(issue);
  const base = hasPullRequest(issue) ? repoUrl(snapshot, issue) : undefined;
  const inner = base ? linkTo(`${base}/pull/${issue.pullRequests[0]}`, escapeHtml(text)) : escapeHtml(text);
  const cellStyle = hasPullRequest(issue) ? style : { dimColor: Boolean(text) };
  return `<span class="${['pr', tone(cellStyle)].filter(Boolean).join(' ')}">${inner}</span>`;
};

const issueRow = (snapshot, { issue, epic }, open) => {
  const style = { dimColor: issue.state === 'closed' };
  const disclosureClass = ['plain', 'disclosure', tone(style)].filter(Boolean).join(' ');
  const disclosure = isEpicRow(issue, epic)
    ? `<button type="button" class="${disclosureClass}" data-epic="${issue.number}">${epicMark(open.has(issue.number))}</button>`
    : '<span class="disclosure"></span>';
  const note = issue.note ? span('note', `  ${issue.note}`, { dimColor: true }) : '';
  const title = span('title', row(issue), style);
  return [
    `<div class="${['issue-row', epic === undefined ? '' : 'sub', tone(style)].filter(Boolean).join(' ')}" data-number="${issue.number}">`,
    disclosure,
    lead(issueEmoji(issue), issueDot(issue), style, issueDotStyle(issue, style)),
    epic === undefined ? '' : `<span class="indent">${SUB_INDENT}</span>`,
    `<span class="text">${title}${note}</span>`,
    prCell(snapshot, issue, style),
    '</div>',
  ].join('');
};

export const issueList = (snapshot, open, withClosed) => {
  const rows = listRows(snapshot.issues ?? [], open, withClosed);
  if (rows.length === 0) {
    return '';
  }
  const header = `<div class="list-header"><span class="issue-header dim">${ISSUE_HEADER}</span><span class="pr-header dim">${PR_HEADER}</span></div>`;
  const body = rows.map(each => (each.toggle ? closedToggle(each.issue, withClosed.has(each.issue.number)) : issueRow(snapshot, each, open)));
  return `<hr class="rule" />${header}${body.join('')}`;
};

// Polls tf's snapshot into `section`; a click on an epic's disclosure or its closed toggle opens or shuts it, kept in
// this page alone as the pane keeps it in its session. The robot and gear open their views outside what a poll redraws.
export const mountPane = (section, { pollMs = 3000 } = {}) => {
  const open = new Set();
  const withClosed = new Set();
  let snapshot = { issues: [] };
  section.innerHTML =
    '<div class="pane-status"></div><p class="pane-notice dim" aria-live="polite"></p><div class="pane-popover" hidden></div><div class="pane-list"></div>';
  const [statusCell, notice, popover, list] = section.children;
  let views;
  const draw = () => {
    statusCell.innerHTML = statusRow(snapshot, views?.opened());
    list.innerHTML = issueList(snapshot, open, withClosed) + failureRows(snapshot);
  };
  views = mountViews({ popover, notice, changed: draw });
  const flip = (set, number) => {
    if (!set.delete(number)) {
      set.add(number);
    }
    draw();
  };
  statusCell.addEventListener('click', event => {
    const view = event.target.closest('[aria-expanded]');
    if (view) {
      views.select(view.dataset.action);
    }
  });
  list.addEventListener('click', event => {
    const epic = event.target.closest('[data-epic]');
    if (epic) {
      flip(open, Number(epic.dataset.epic));
    }
    const closed = event.target.closest('[data-closed]');
    if (closed) {
      flip(withClosed, Number(closed.dataset.closed));
    }
  });
  const load = async () => {
    const answer = await fetch('/api/state').catch(() => undefined);
    const body = answer ? await answer.json().catch(() => undefined) : undefined;
    snapshot = answer?.ok && body ? body : { issues: snapshot.issues, error: body?.error ?? "tf isn't running" };
    draw();
  };
  const poll = () => load().finally(() => setTimeout(poll, pollMs));
  draw();
  poll();
};
