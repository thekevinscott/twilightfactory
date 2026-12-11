import { FAILED } from '../mod/hooks/pane-look.ts';
import { escapeHtml } from '/html.js';
import { issueView } from '/issue.js';
import { followTransitions } from '/machine-transitions.js';

const LOADING = 'Loading…';
// The mod's label for a failed read; the loop's own words never reach the page (#835).
const READ_FAILED = 'tf crashed';
// The mod's toast for a refused agent, with its fixed label for the kind; crashed when the loop names none (#835).
const startFailed = (number, kind) => `tf: no agent on #${number}: ${Object.hasOwn(FAILED, kind) ? FAILED[kind] : FAILED.crashed}`;

const rowsOf = issues => issues.flatMap(issue => [issue, ...rowsOf(issue.subIssues ?? [])]);

const empty = text => `<p class="empty">${escapeHtml(text)}</p>`;

const refusal = text => `<p class="start-failure">${escapeHtml(text)}</p>`;

const viewHtml = (detail, issues, live, failure, refused, machine, machines) => {
  if (failure) {
    return empty(failure);
  }
  if (!detail) {
    return empty(LOADING);
  }
  const view = issueView(detail, issues, live, machine, machines);
  return refused ? view.replace('</nav>', `</nav>${refusal(refused)}`) : view;
};

const answered = async answer => {
  const body = await answer.json();
  if (!answer.ok) {
    throw Object.assign(new Error(body.error ?? `tf's loop answered ${answer.status}`), { kind: body.kind });
  }
  return body;
};

// The issue the tf pane shows in place of its list, as the mod's issue view takes over its pane (#2119): its read and
// what its start agent press answered. `changed` redraws the pane.
export const issueSlot = ({ changed }) => {
  let opened;
  let detail;
  let machine;
  // The machines the issue entered that a click opened, by kind (#2705).
  let entered = {};
  let failure;
  let refused;
  let asked;
  // Followed from the page's start, so an issue opened later already shows what changed before (#2537).
  followTransitions(() => {
    if (opened !== undefined) {
      changed();
    }
  });
  const read = async number => {
    // A loop that runs no machine for the issue answers none, and the view goes without its diagram.
    const [answer, held] = await Promise.all([
      fetch(`/api/issue?number=${number}`)
        .then(answered)
        .then(
          body => ({ body }),
          () => ({ failed: READ_FAILED }),
        ),
      fetch(`/api/machine?number=${number}`)
        .then(answered)
        .catch(() => undefined),
    ]);
    if (opened !== number) {
      return;
    }
    detail = answer.body ?? detail;
    machine = held ?? machine;
    failure = answer.body ? undefined : answer.failed;
    changed();
  };
  // The loop's read of a machine the issue entered: its pull request's, or its agent's.
  const enteredQuery = kind => {
    if (kind === 'agent') {
      return { kind, of: 'issue', number: String(opened) };
    }
    return detail?.pullRequest ? { kind, number: String(detail.pullRequest.number) } : undefined;
  };
  const readEntered = async kind => {
    const query = enteredQuery(kind);
    if (!query) {
      return;
    }
    const number = opened;
    const held = await fetch(`/api/machine?${new URLSearchParams(query)}`)
      .then(answered)
      .catch(() => undefined);
    if (opened === number && kind in entered && held) {
      entered = { ...entered, [kind]: held };
      changed();
    }
  };
  const toggleEntered = kind => {
    if (kind in entered) {
      const { [kind]: _, ...rest } = entered;
      entered = rest;
      changed();
      return;
    }
    entered = { ...entered, [kind]: undefined };
    void readEntered(kind);
  };
  const start = async number => {
    asked = 'starting agent…';
    refused = undefined;
    changed();
    await fetch(`/api/issues/${number}/start`, { method: 'POST' })
      .then(answered)
      .then(
        () => {
          asked = 'agent asked';
        },
        error => {
          asked = undefined;
          refused = opened === number ? startFailed(number, error?.kind) : undefined;
        },
      );
    if (opened === number) {
      changed();
    }
  };
  return {
    opened: () => opened,
    open: number => {
      opened = number;
      detail = undefined;
      machine = undefined;
      entered = {};
      failure = undefined;
      refused = undefined;
      asked = undefined;
      changed();
      void read(number);
    },
    shut: () => {
      opened = undefined;
      changed();
    },
    refresh: () => {
      if (opened === undefined) {
        return;
      }
      for (const kind of Object.keys(entered)) {
        void readEntered(kind);
      }
      return read(opened);
    },
    paint: (put, list, issues, live) => {
      // The mod's spawn runs after the loop accepts a start, so its refusal arrives later, on the issue's row (#2395).
      const spawnRefused = rowsOf(issues).find(({ number }) => number === opened)?.refusal;
      const shownRefusal = refused ?? (spawnRefused ? startFailed(opened, spawnRefused.kind) : undefined);
      put(
        `<hr class="rule" /><div class="issue-view">${viewHtml(detail, issues, live, failure, shownRefusal, machine, { opened: entered, ready: changed })}</div>`,
      );
      const button = list.querySelector('[data-start]');
      if (button && asked && button.textContent !== asked) {
        button.disabled = true;
        button.textContent = asked;
      }
    },
    // A press on the issue's back or start agent button; true when it was one.
    click: (target, shut) => {
      if (opened === undefined) {
        return false;
      }
      if (target.closest('[data-back]')) {
        shut();
        return true;
      }
      const machineButton = target.closest('[data-open-machine]');
      if (machineButton) {
        toggleEntered(machineButton.dataset.openMachine);
        return true;
      }
      if (target.closest('[data-start]')) {
        if (!asked) {
          void start(opened);
        }
        return true;
      }
      return false;
    },
  };
};
