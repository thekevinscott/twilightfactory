import { escapeHtml } from './html.js';

// Kept per machine: enough to follow what changed while nobody watched, without growing for the life of the tab.
const KEPT = 10;
// A browser shuts an EventSource for good on the 503 the review server answers while tf's loop restarts (#2265).
const RETRY_MS = 3000;

const key = (machine, id) => `${machine} ${id}`;

// Each machine's recent transitions as the loop's /api/machines stream reported them, timed when the page saw them
// (#2537). Kept only in this tab; the stream itself carries no history.
const states = new Map();
const transitions = new Map();
const listeners = new Set();

const record = machines => {
  const at = new Date().toISOString();
  let moved = false;
  for (const { machine, id, state } of machines) {
    const name = key(machine, id);
    const from = states.get(name);
    states.set(name, state);
    if (from !== undefined && from !== state) {
      transitions.set(name, [{ from, to: state, at }, ...(transitions.get(name) ?? [])].slice(0, KEPT));
      moved = true;
    }
  }
  if (moved) {
    for (const listener of listeners) {
      listener();
    }
  }
};

let following = false;
const follow = () => {
  const stream = new EventSource('/api/machines');
  stream.addEventListener('message', event => record(JSON.parse(event.data).machines ?? []));
  stream.addEventListener('error', () => {
    if (stream.readyState === EventSource.CLOSED) {
      setTimeout(follow, RETRY_MS);
    }
  });
};

// Starts following the stream once per tab; `changed` runs after each pass that moved a machine.
export const followTransitions = changed => {
  listeners.add(changed);
  if (!following) {
    following = true;
    follow();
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
