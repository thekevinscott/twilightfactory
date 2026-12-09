import { escapeHtml } from '/html.js';

// The mod pane's settings (settings.tsx) and scheduled-agents (scheduled.tsx) views, acting through tf's loop (#2108).

const NO_SETTINGS = 'No settings yet.';
const NO_AGENTS = 'No scheduled agents.';

const empty = text => `<p class="empty">${escapeHtml(text)}</p>`;

const toggle = on => (on ? '━● on' : '◯━ off');

const shownValue = value => (typeof value === 'string' ? value : JSON.stringify(value));

// Cron times are UTC, so the list says so rather than move them to the browser's zone.
const shownFire = iso => (iso ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : 'no next run');

const setting = ([key, value]) => {
  const name = escapeHtml(key);
  if (typeof value === 'boolean') {
    const control = `<button type="button" role="switch" aria-checked="${value}" aria-label="${name}" data-toggle="${name}">${toggle(value)}</button>`;
    return `<li class="setting"><span class="key">${name}</span>${control}</li>`;
  }
  const input = `<input aria-label="${name}" name="value" value="${escapeHtml(shownValue(value))}" />`;
  return `<li class="setting"><span class="key">${name}</span><form data-setting="${name}">${input}<button type="submit">save</button></form></li>`;
};

export const settingsView = values => {
  const entries = Object.entries(values);
  return entries.length > 0 ? `<ul class="settings">${entries.map(setting).join('')}</ul>` : empty(NO_SETTINGS);
};

const agent = ({ name, next }) =>
  `<li><button type="button" class="scheduled-agent" data-agent="${escapeHtml(name)}"><span class="name">${escapeHtml(name)}</span><span class="next">${escapeHtml(shownFire(next))}</span></button></li>`;

export const scheduledView = ({ agents }) => (agents.length > 0 ? `<ul class="scheduled">${agents.map(agent).join('')}</ul>` : empty(NO_AGENTS));

const ask = async (method, pathname) => {
  const answer = await fetch(`/api${pathname}`, { method });
  const body = await answer.json();
  if (!answer.ok) {
    throw new Error(body.error ?? `tf answered ${answer.status}`);
  }
  return body;
};

// A setting's value is JSON, as `tf set` takes it; text that isn't JSON is a string.
const parsed = text => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

export const mountPane = ({ popover, notice, buttons }) => {
  let open;
  const say = text => {
    notice.textContent = text;
  };
  const show = html => {
    popover.innerHTML = html;
  };
  const loads = {
    settings: async () => show(settingsView(await ask('GET', '/settings'))),
    scheduled: async () => show(scheduledView(await ask('GET', '/agents'))),
  };
  const load = () => loads[open]?.().catch(error => show(empty(`tf ${error.message}`)));
  const close = () => {
    open = undefined;
    popover.hidden = true;
    popover.replaceChildren();
    for (const button of buttons) {
      button.setAttribute('aria-expanded', 'false');
    }
  };
  const select = button => {
    const { view } = button.dataset;
    if (open === view) {
      return close();
    }
    close();
    open = view;
    button.setAttribute('aria-expanded', 'true');
    popover.hidden = false;
    show(empty('loading…'));
    load();
  };
  for (const button of buttons) {
    button.addEventListener('click', () => select(button));
  }
  const save = (key, value) =>
    ask('POST', `/settings?key=${encodeURIComponent(key)}&value=${encodeURIComponent(JSON.stringify(value))}`)
      .catch(error => say(`tf: couldn't set ${key}: ${error.message}`))
      .finally(load);
  // Kevin confirms, as the mod's dialog asks him to.
  const run = async name => {
    // biome-ignore lint/suspicious/noAlert: the mod asks in a dialog too.
    if (!globalThis.confirm(`Run ${name} now?`)) {
      return;
    }
    close();
    const { message } = await ask('POST', `/agents/run?name=${encodeURIComponent(name)}`).catch(error => ({
      message: `${name} not started: ${error.message}`,
    }));
    say(`tf: ${message}`);
  };
  popover.addEventListener('click', event => {
    const toggled = event.target.closest('[data-toggle]');
    if (toggled) {
      return save(toggled.dataset.toggle, toggled.getAttribute('aria-checked') !== 'true');
    }
    const row = event.target.closest('[data-agent]');
    if (row) {
      run(row.dataset.agent);
    }
  });
  popover.addEventListener('submit', event => {
    event.preventDefault();
    const form = event.target.closest('[data-setting]');
    save(form.dataset.setting, parsed(form.elements.value.value));
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && open) {
      close();
    }
  });
};
