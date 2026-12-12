import { openAgentPane } from './agent-pane.js';

// The session's running subagents, as Claude Code's terminal lists them: each one's name and what it is doing now
// (#2641). An agent opens to its own messages, read again whenever its activity changes. Dragged to the right of the
// chat, it opens in a pane of its own and leaves the list until that pane collapses (#2923).

// How far, in pixels, a press on an agent moves before it counts as a drag rather than a click.
const DRAG = 8;

const element = (tag, className, textContent = '') => Object.assign(document.createElement(tag), { className, textContent });

const turnsOf = async id => {
  const answer = await fetch(`/api/chat/agent?id=${encodeURIComponent(id)}`).catch(() => undefined);
  const body = answer?.ok ? await answer.json().catch(() => undefined) : undefined;
  return Array.isArray(body?.turns) ? body.turns : [];
};

// Calls `drop` with where a press that moved further than a click let go. `took` says, once, whether the last press
// was such a drag, so its click can be ignored.
const draggable = (button, drop) => {
  let press;
  let dragged = false;
  button.addEventListener('pointerdown', event => {
    event.preventDefault();
    press = event.clientX;
    dragged = false;
    button.setPointerCapture(event.pointerId);
  });
  button.addEventListener('pointermove', event => {
    if (press !== undefined && Math.abs(event.clientX - press) > DRAG) {
      dragged = true;
      document.body.classList.add('agent-dragging');
    }
  });
  button.addEventListener('pointerup', event => {
    press = undefined;
    document.body.classList.remove('agent-dragging');
    if (dragged) {
      drop(event.clientX);
    }
  });
  return {
    took: () => {
      const was = dragged;
      dragged = false;
      return was;
    },
  };
};

export const mountAgents = list => {
  // Each drawn agent by id, with what it last showed.
  const drawn = new Map();
  let latest = [];

  const expanded = entry => entry.button.getAttribute('aria-expanded') === 'true';

  const load = async (id, entry) => {
    const turns = await turnsOf(id);
    if (drawn.get(id) !== entry) {
      return;
    }
    if (entry.pane) {
      entry.pane.show(turns);
    }
    if (expanded(entry)) {
      entry.log.replaceChildren(...turns.map(turn => element('p', `message ${turn.role}`, turn.text)));
    }
  };

  const pullOut = (agent, entry) => {
    entry.pane = openAgentPane(agent.name, () => {
      entry.pane = undefined;
      show(latest);
    });
    entry.item.remove();
    list.hidden = list.children.length === 0;
    void load(agent.id, entry);
  };

  const draw = agent => {
    const item = element('li', 'chat-agent');
    const button = element('button', 'chat-agent-head');
    button.type = 'button';
    button.setAttribute('aria-expanded', 'false');
    const name = element('span', 'chat-agent-name', agent.name);
    const activity = element('span', 'chat-agent-activity');
    button.append(name, activity);
    const log = element('div', 'chat-agent-log');
    log.hidden = true;
    item.append(button, log);
    const entry = { item, button, activity, log, shown: undefined, pane: undefined, name: agent.name };
    const expand = opening => {
      button.setAttribute('aria-expanded', String(opening));
      log.hidden = !opening;
      if (opening) {
        void load(agent.id, entry);
      }
    };
    entry.open = () => {
      if (entry.pane) {
        return;
      }
      if (!expanded(entry)) {
        expand(true);
      }
      item.scrollIntoView({ block: 'nearest' });
    };
    const drag = draggable(button, x => {
      if (x > list.closest('.chat').getBoundingClientRect().right) {
        pullOut(agent, entry);
      }
    });
    button.addEventListener('click', () => {
      if (drag.took()) {
        return;
      }
      expand(!expanded(entry));
    });
    return entry;
  };

  const drop = ids => {
    for (const [id, entry] of drawn) {
      if (!ids.has(id)) {
        entry.item.remove();
        entry.pane?.close();
        drawn.delete(id);
      }
    }
  };

  const update = agent => {
    const entry = drawn.get(agent.id) ?? draw(agent);
    drawn.set(agent.id, entry);
    if (entry.shown !== agent.activity) {
      entry.shown = agent.activity;
      entry.activity.textContent = agent.activity;
      if (expanded(entry) || entry.pane) {
        void load(agent.id, entry);
      }
    }
    if (!entry.pane) {
      list.append(entry.item);
    }
  };

  const show = agents => {
    latest = agents;
    drop(new Set(agents.map(agent => agent.id)));
    for (const agent of agents) {
      update(agent);
    }
    list.hidden = list.children.length === 0;
  };

  // The system tab's card opens its culprit's agent by name (#2870).
  globalThis.addEventListener('tf:agent', event => {
    [...drawn.values()].find(({ name }) => name === event.detail)?.open();
  });

  show([]);
  return { show, reset: () => show([]) };
};
