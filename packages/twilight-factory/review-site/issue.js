import { marked } from 'marked';
import { canStart, owns } from '../mod/hooks/live-marks.ts';
import { escapeHtml } from './html.js';

const START_AGENT = 'start agent';
const ESC_HINT = 'Esc back';

const markdown = text => `<div class="markdown">${marked.parse(text || '_No description._', { async: false })}</div>`;

const byline = ({ author, labels }) => [author, ...(labels.length > 0 ? [labels.join(', ')] : [])].join(' · ');

const comment = ({ author, createdAt, body }) => {
  const by = `${author} ${createdAt.slice(0, 10)}`;
  return `<section class="comment"><h3>${escapeHtml(by)}</h3>${markdown(body)}</section>`;
};

// Start agent shows by the mod's check (mod/hooks/issue.tsx), on the session's live agents the loop serves.
// A caller with no live agents to give falls back on the row's WORKING status (#1276, #2144).
const workingOn = (issues, number, live) => {
  if (live !== undefined) {
    return live.some(owns(number));
  }
  const listed = [...issues, ...issues.flatMap(top => top.subIssues ?? [])].find(row => row.number === number);
  return listed?.status === 'WORKING';
};

const shown = value => {
  if (value === undefined || value === null) {
    return 'none';
  }
  if (typeof value === 'boolean') {
    return value ? 'yes' : 'no';
  }
  if (Array.isArray(value)) {
    return value.length > 0 ? value.join(', ') : 'none';
  }
  if (typeof value === 'object') {
    return Object.entries(value)
      .map(([name, each]) => `${name} ${shown(each)}`)
      .join(', ');
  }
  return String(value);
};

const inputList = inputs => {
  const rows = Object.entries(inputs ?? {}).map(
    ([name, value]) => `<dt>${escapeHtml(name)}</dt><dd data-input="${escapeHtml(name)}">${escapeHtml(shown(value))}</dd>`,
  );
  return rows.length > 0 ? `<dl class="inputs">${rows.join('')}</dl>` : '';
};

const stateList = (states, current) => {
  const items = (states ?? []).map(state => {
    const mark = state === current ? ' class="current" aria-current="true"' : '';
    return `<li data-state="${escapeHtml(state)}"${mark}>${escapeHtml(state)}</li>`;
  });
  return items.length > 0 ? `<ol class="states">${items.join('')}</ol>` : '';
};

const machineSection = ({ machine, name, state, states, inputs, entered = [] }, inner = []) => {
  const title = [`${machine} machine`, name].filter(Boolean).join(': ');
  const current = state ? ` data-state="${escapeHtml(state)}"` : '';
  return [
    `<section class="machine" data-machine="${escapeHtml(machine)}"${current}>`,
    `<h3>${escapeHtml(title)}</h3>`,
    stateList(states, state),
    inputList(inputs),
    ...entered.map(each => machineSection(each)),
    ...inner,
    '</section>',
  ].join('');
};

// The pull request is the issue's own read; the loop's machine read has the rest (#2535).
const pullRequestSection = pull =>
  pull
    ? `<section class="machine" data-machine="pull-request"><h3>pull-request machine: <a href="${escapeHtml(pull.url)}" target="_blank" rel="noreferrer">#${pull.number}</a></h3></section>`
    : '';

// The issue's state diagram: its machine with the current state marked, the inputs that decided it, and the machines it
// entered (#2535).
const machineView = (machine, detail) => (machine ? machineSection(machine, [pullRequestSection(detail.pullRequest)]) : '');

// One issue as the mod's issue view shows it in the tf pane, with its back and start agent buttons (#2105, #2119, #2120).
export const issueView = (detail, issues, live, machine) => {
  const buttons = [`<button type="button" class="back" data-back>${ESC_HINT}</button>`];
  const working = workingOn(issues, detail.number, live);
  if (canStart(issues, detail.number, working)) {
    buttons.push(`<button type="button" class="start" data-start>${START_AGENT}</button>`);
  }
  const heading = `#${detail.number} ${detail.title}`;
  return [
    `<nav class="issue-buttons">${buttons.join('')}</nav>`,
    `<h2>${escapeHtml(heading)}</h2>`,
    `<p class="byline">${escapeHtml(byline(detail))}</p>`,
    `<p class="byline"><a href="${escapeHtml(detail.url)}" target="_blank" rel="noreferrer">${escapeHtml(detail.url)}</a></p>`,
    machineView(machine, detail),
    markdown(detail.body),
    ...detail.comments.map(comment),
  ].join('');
};
