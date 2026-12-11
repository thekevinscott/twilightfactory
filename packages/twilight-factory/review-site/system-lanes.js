import { escapeHtml } from '/html.js';
import { countdown } from './countdown.js';
import { empty, link, numbered, span } from './system-html.js';

const NO_RIDERS = 'No open pull request rides it.';

// Bubbles drift out of step, each by its own number, so the queue never moves as one.
const DRIFT_STEPS = 7;
const DRIFT_STEP_S = 0.9;

// The system view's reason for a pull request no train holds yet.
export const WAITING = 'waiting for the next train';

// A word on a circle that can't be picked for a train, for why (#3226). Its whole reason stays in the hover.
const WHY = [
  ['a draft', 'draft'],
  ['into ', 'not main'],
  ['conflicts', 'conflicts'],
  ['left out', 'left out'],
  ['held', 'held'],
];
export const why = reason => WHY.find(([start]) => reason.startsWith(start))?.[1] ?? 'not ready';

// A circle: its issue's number over a PR button, or its own number when it has no issue, with the title and why it
// waits in the hover (#2213, #2571). A waiting one can be picked for a new train (#2872).
// One waiting for the next train has a clock at its top left until that train leaves (#2944).
const cell = ({ number, title, url, issue, culprit, reason, departs }) => {
  const parts = issue
    ? [link(issue.url, span('number', numbered(issue.number)), 'issue'), link(url, 'PR', 'pull')]
    : [link(url, span('number', numbered(number)), 'pull')];
  parts.push(span('title', title));
  if (culprit) {
    parts.push(span('mark', 'culprit'));
  }
  if (reason) {
    parts.push(span('reason', reason));
  }
  if (reason && reason !== WAITING) {
    parts.push(span('why', why(reason)));
  }
  if (departs) {
    parts.push(countdown({ ...departs, label: 'the next train leaves in' }));
  }
  const names = ['cell', issue ? 'paired' : '', culprit ? 'culprit' : ''].filter(Boolean).join(' ');
  const hint = [title, reason].filter(Boolean).join(': ');
  const drift = `--drift: -${(number % DRIFT_STEPS) * DRIFT_STEP_S}s`;
  const waiting = reason === WAITING ? ' data-waiting' : '';
  return `<li class="${names}" data-pull="${number}"${waiting} title="${escapeHtml(hint)}" style="${drift}">${parts.join('')}</li>`;
};

// An issue tf's agent works on before it has a pull request: its own circle, with its title in the hover (#2568).
export const issueCell = ({ number, title, url }) => {
  const parts = [link(url, escapeHtml(numbered(number)), 'issue'), span('title', title)];
  const drift = `--drift: -${(number % DRIFT_STEPS) * DRIFT_STEP_S}s`;
  return `<li class="cell working" data-issue="${number}" title="${escapeHtml(title)}" style="${drift}">${parts.join('')}</li>`;
};

export const cells = list => `<ul class="riders">${list.map(cell).join('')}</ul>`;

export const ridersOf = riders => (riders.length > 0 ? cells(riders) : empty(NO_RIDERS));
