import { RUN_MENU, runLabel } from '../mod/hooks/pane-look.ts';
import { escapeHtml, morph } from '/html.js';
import { countdown, runCountdowns, tickCountdowns } from './countdown.js';

// The mod pane's settings (settings.tsx) and scheduled-agents (scheduled.tsx) views, acting through tf's loop (#2108),
// opened from the status row (#2117), and the status button's run menu (menu.tsx, #2109).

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

// An inactive agent's cron starts nothing (#2347), so it shows as off. An active one counts down to its next run (#2952).
const agent = ({ name, next, last, active }) => {
  const off = active === false;
  const clock = !off && next && last ? countdown({ ends: next, totalMs: Date.parse(next) - Date.parse(last), label: 'the next run starts in' }) : '';
  return `<li><button type="button" class="scheduled-agent" data-agent="${escapeHtml(name)}"><span class="name">${escapeHtml(name)}</span><span class="next">${escapeHtml(off ? 'off' : shownFire(next))}</span>${clock}</button></li>`;
};

export const scheduledView = ({ agents }) => (agents.length > 0 ? `<ul class="scheduled">${agents.map(agent).join('')}</ul>` : empty(NO_AGENTS));

const runItem = kind => `<li><button type="button" class="plain" data-run="${kind}">${escapeHtml(runLabel(kind))}</button></li>`;

export const runMenu = () => `<ul class="run-menu">${RUN_MENU.map(runItem).join('')}</ul>`;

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

// Opens one view at a time below the status row, as the mod opens its popovers; `changed` redraws the row's buttons.
export const mountViews = ({ popover, home, toast: say, changed }) => {
  let open;
  const show = html => {
    morph(popover, html);
    tickCountdowns(popover);
  };
  runCountdowns(popover);
  const loads = {
    settings: async () => show(settingsView(await ask('GET', '/settings'))),
    scheduled: async () => show(scheduledView(await ask('GET', '/agents'))),
    // The menu takes the keys, as the mod rings its first item.
    menu: async () => {
      show(runMenu());
      popover.querySelector('button')?.focus();
    },
  };
  const load = () => loads[open]?.().catch(error => show(empty(`tf ${error.message}`)));
  const close = () => {
    const hadKeys = popover.contains(document.activeElement);
    open = undefined;
    popover.hidden = true;
    popover.replaceChildren();
    if (hadKeys) {
      home.focus({ preventScroll: true });
    }
    changed();
  };
  const select = view => {
    if (open === view) {
      return close();
    }
    open = view;
    popover.hidden = false;
    show(empty('loading…'));
    changed();
    load();
  };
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
  // The mod's words for a run it started or couldn't; the loop's reason stays out of the toast.
  const dispatch = async kind => {
    close();
    const answer = await fetch(`/api/dispatch?kind=${kind}`, { method: 'POST' }).catch(() => undefined);
    say(answer?.ok ? `tf: started a ${kind} run on main` : `tf: couldn't start a ${kind} run`);
  };
  popover.addEventListener('click', event => {
    const picked = event.target.closest('[data-run]');
    if (picked) {
      return dispatch(picked.dataset.run);
    }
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
  // A dropdown shuts on a click outside it (#2621). The status row's view buttons open and shut it themselves, and a
  // click that redrew the view has a target no longer on the page.
  document.addEventListener('click', event => {
    const { target } = event;
    if (open && target.isConnected && !popover.contains(target) && !target.closest('[aria-expanded], [data-action="status"]')) {
      close();
    }
  });
  return { select, opened: () => open };
};
