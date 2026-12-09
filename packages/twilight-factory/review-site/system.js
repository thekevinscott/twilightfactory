import { escapeHtml } from '/html.js';

const NO_RIDERS = 'No open pull request rides it.';
const NO_TRAIN = 'No train is open.';

const empty = text => `<p class="empty">${text}</p>`;

const numbered = number => `#${number}`;

const span = (name, text) => `<span class="${name}">${escapeHtml(text)}</span>`;

const link = (url, inner, name = '') => `<a class="${name}" href="${escapeHtml(url)}" target="_blank" rel="noreferrer">${inner}</a>`;

const cell = ({ number, title, url, culprit, reason }) => {
  const parts = [link(url, [span('number', numbered(number)), span('title', title)].join(' '))];
  if (culprit) {
    parts.push(span('mark', 'culprit'));
  }
  if (reason) {
    parts.push(span('reason', reason));
  }
  return `<li class="${culprit ? 'cell culprit' : 'cell'}">${parts.join('')}</li>`;
};

const cells = list => `<ul class="riders">${list.map(cell).join('')}</ul>`;

const lane = ({ branch, number, url, state, riders }) => {
  const header = [link(url, escapeHtml(branch), 'branch'), span('pull', numbered(number)), span('state', state)].join(' ');
  const body = riders.length > 0 ? cells(riders) : empty(NO_RIDERS);
  return `<section class="lane" data-branch="${escapeHtml(branch)}" data-state="${escapeHtml(state)}"><header>${header}</header>${body}</section>`;
};

export const systemView = ({ lanes, apart }) => {
  const shown = lanes.length > 0 ? lanes.map(lane) : [empty(NO_TRAIN)];
  if (apart.length > 0) {
    shown.push(`<section class="apart"><h2>On no train</h2>${cells(apart)}</section>`);
  }
  return shown.join('');
};

// The loop answers from what it holds, so a poll sends nothing to GitHub.
export const mountSystem = (main, { pollMs = 3000 } = {}) => {
  const show = text => main.replaceChildren(Object.assign(document.createElement('p'), { className: 'empty', textContent: text }));
  const load = async () => {
    const answer = await fetch('/api/system');
    const body = await answer.json();
    if (!answer.ok) {
      throw new Error(body.error ?? `the system view answered ${answer.status}`);
    }
    main.innerHTML = systemView(body);
  };
  const poll = () =>
    load()
      .catch(error => show(error.message))
      .finally(() => setTimeout(poll, pollMs));
  poll();
};
