import { marked } from 'marked';
import { canStart, owns } from '../mod/hooks/live-marks.ts';
import { escapeHtml } from './html.js';
import { diagramHtml } from './machine-diagram.js';
import { transitionsHtml } from './machine-transitions.js';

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

// Drawn as its README's flowchart when the loop sends it (#2705), else as a row of its states.
const stateView = ({ diagram, state, states }, ready) => (diagram ? diagramHtml(diagram, state, ready) : stateList(states, state));

const machineSection = ({ machine, number, name, state, states, diagram, inputs }, ready, inner = []) => {
  const title = [`${machine} machine`, name].filter(Boolean).join(': ');
  const current = state ? ` data-state="${escapeHtml(state)}"` : '';
  return [
    `<section class="machine" data-machine="${escapeHtml(machine)}"${current}>`,
    `<h3>${escapeHtml(title)}</h3>`,
    stateView({ diagram, state, states }, ready),
    transitionsHtml(machine, number),
    inputList(inputs),
    ...inner,
    '</section>',
  ].join('');
};

// A machine the issue entered, its agent or its pull request: its title opens its own machine in place, read from the
// loop on the click (#2705). Until then it shows what the issue's read knows of it.
const enteredSection = (machine, id, label, known, opened, ready) => {
  const view = opened ?? known ?? {};
  const stateAttribute = view.state ? ` data-state="${escapeHtml(view.state)}"` : '';
  const heading = escapeHtml(machine.concat(' machine'));
  const opener = `<button type="button" class="plain" data-open-machine="${escapeHtml(machine)}" aria-expanded="${Boolean(opened)}">${heading}</button>`;
  const named = label ? ': '.concat(label) : '';
  return [
    `<section class="machine" data-machine="${escapeHtml(machine)}"${stateAttribute}>`,
    `<h3>${opener}${named}</h3>`,
    opened ? stateView(opened, ready) : '',
    transitionsHtml(machine, id),
    inputList(view.inputs),
    '</section>',
  ].join('');
};

// The pull request is the issue's own read; the loop's machine read has the rest (#2535).
const pullRequestSection = (pull, opened, ready) =>
  pull
    ? enteredSection(
        'pull-request',
        pull.number,
        `<a href="${escapeHtml(pull.url)}" target="_blank" rel="noreferrer">#${pull.number}</a>`,
        undefined,
        opened,
        ready,
      )
    : '';

const agentSection = (agent, opened, ready) => enteredSection('agent', agent.name, escapeHtml(agent.name ?? ''), agent, opened, ready);

// The issue's state diagram: its machine with the current state lit, the inputs that decided it, and the machines it
// entered, each opened on a click (#2535, #2705).
const machineView = (machine, detail, { opened = {}, ready = () => undefined } = {}) =>
  machine
    ? machineSection(machine, ready, [
        ...(machine.entered ?? []).filter(each => each.machine === 'agent').map(each => agentSection(each, opened.agent, ready)),
        pullRequestSection(detail.pullRequest, opened['pull-request'], ready),
      ])
    : '';

// One issue as the mod's issue view shows it in the tf pane, with its back and start agent buttons (#2105, #2119, #2120).
export const issueView = (detail, issues, live, machine, machines) => {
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
    machineView(machine, detail, machines),
    markdown(detail.body),
    ...detail.comments.map(comment),
  ].join('');
};
