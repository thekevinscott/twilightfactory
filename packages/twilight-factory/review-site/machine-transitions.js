import { escapeHtml } from './html.js';

// Kept per machine: enough to follow what changed while nobody watched, without growing for the life of the tab.
const KEPT = 10;
const key = (machine, id) => `${machine} ${id}`;

// Each machine's recent transitions as the loop's /api/machines stream reported them, timed when the page saw them
// (#2537). Kept only in this tab; the stream itself carries no history. Fed from the issue view's own stream: a second
// one per tab took a browser's last connection to the site, and the chat's send hung behind it.
const states = new Map();
const transitions = new Map();

export const recordTransitions = machines => {
  const at = new Date().toISOString();
  for (const { machine, id, state } of machines) {
    const name = key(machine, id);
    const from = states.get(name);
    states.set(name, state);
    if (from !== undefined && from !== state) {
      transitions.set(name, [{ from, to: state, at }, ...(transitions.get(name) ?? [])].slice(0, KEPT));
    }
  }
};

const clock = at => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

// Newest first: the state left, the state entered and when.
export const transitionsHtml = (machine, id) => {
  const items = (transitions.get(key(machine, id)) ?? []).map(
    ({ from, to, at }) =>
      `<li data-from="${escapeHtml(from)}" data-to="${escapeHtml(to)}"><time datetime="${at}">${clock(at)}</time> ${escapeHtml(from)} → ${escapeHtml(to)}</li>`,
  );
  return items.length > 0 ? `<ol class="transitions">${items.join('')}</ol>` : '';
};
