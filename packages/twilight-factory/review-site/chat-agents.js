// The session's running subagents, as Claude Code's terminal lists them: each one's name and what it is doing now
// (#2641). An agent opens to its own messages, read again whenever its activity changes.

const element = (tag, className, textContent = '') => Object.assign(document.createElement(tag), { className, textContent });

const turnsOf = async id => {
  const answer = await fetch(`/api/chat/agent?id=${encodeURIComponent(id)}`).catch(() => undefined);
  const body = answer?.ok ? await answer.json().catch(() => undefined) : undefined;
  return Array.isArray(body?.turns) ? body.turns : [];
};

export const mountAgents = list => {
  // Each drawn agent by id, with what it last showed.
  const drawn = new Map();

  const load = async (id, entry) => {
    const turns = await turnsOf(id);
    if (drawn.get(id) === entry && entry.button.getAttribute('aria-expanded') === 'true') {
      entry.log.replaceChildren(...turns.map(turn => element('p', `message ${turn.role}`, turn.text)));
    }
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
    const entry = { item, button, activity, log, shown: undefined, name: agent.name };
    const expand = opening => {
      button.setAttribute('aria-expanded', String(opening));
      log.hidden = !opening;
      if (opening) {
        void load(agent.id, entry);
      }
    };
    entry.open = () => {
      if (button.getAttribute('aria-expanded') !== 'true') {
        expand(true);
      }
      item.scrollIntoView({ block: 'nearest' });
    };
    button.addEventListener('click', () => expand(button.getAttribute('aria-expanded') !== 'true'));
    return entry;
  };

  const show = agents => {
    const ids = new Set(agents.map(agent => agent.id));
    for (const [id, entry] of drawn) {
      if (!ids.has(id)) {
        entry.item.remove();
        drawn.delete(id);
      }
    }
    for (const agent of agents) {
      const entry = drawn.get(agent.id) ?? draw(agent);
      drawn.set(agent.id, entry);
      if (entry.shown !== agent.activity) {
        entry.shown = agent.activity;
        entry.activity.textContent = agent.activity;
        if (entry.button.getAttribute('aria-expanded') === 'true') {
          void load(agent.id, entry);
        }
      }
      list.append(entry.item);
    }
    list.hidden = agents.length === 0;
  };

  // The system tab's card opens its culprit's agent by name (#2870).
  globalThis.addEventListener('tf:agent', event => {
    [...drawn.values()].find(({ name }) => name === event.detail)?.open();
  });

  show([]);
  return { show, reset: () => show([]) };
};
