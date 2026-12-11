import { FAILED } from '../mod/hooks/pane-look.ts';
import { escapeHtml } from '/html.js';
import { issueView } from '/issue.js';

const LOADING = 'Loading…';
// The mod's label for a failed read; the loop's own words never reach the page (#835).
const READ_FAILED = 'tf crashed';
// The mod's toast for a refused agent, with its fixed label for the kind; crashed when the loop names none (#835).
const startFailed = (number, kind) => `tf: no agent on #${number}: ${Object.hasOwn(FAILED, kind) ? FAILED[kind] : FAILED.crashed}`;

// A browser shuts an EventSource for good on the 503 the review server answers while tf's loop restarts (#2265).
const RETRY_MS = 3000;

// A machine's last decision on the loop's stream wins over the read that drew its diagram (#3074).
const decidedOver = (view, entry) => (view && entry ? { ...view, state: entry.state, inputs: entry.input } : view);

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
  // Each machine's last decision from `/api/machines`, by kind and id; the diagrams follow it with no poll (#3074).
  let decisions = new Map();
  let stream;
  const read = async number => {
    const answer = await fetch(`/api/issue?number=${number}`)
      .then(answered)
      .then(
        body => ({ body }),
        () => ({ failed: READ_FAILED }),
      );
    if (opened !== number) {
      return;
    }
    detail = answer.body ?? detail;
    failure = answer.body ? undefined : answer.failed;
    changed();
  };
  // A loop that runs no machine for the issue answers none, and the view goes without its diagram.
  const readMachine = async number => {
    const held = await fetch(`/api/machine?number=${number}`)
      .then(answered)
      .catch(() => undefined);
    if (opened === number && held) {
      machine = held;
      changed();
    }
  };
  const pullRequestKey = () => (detail?.pullRequest ? `pull-request ${detail.pullRequest.number}` : undefined);
  const decide = machines => {
    const before = decisions.get(`issue ${opened}`);
    decisions = new Map(machines.map(entry => [`${entry.machine} ${entry.id}`, entry]));
    const after = decisions.get(`issue ${opened}`);
    // The issue's read also carries the agent it entered, which the stream doesn't, so a new decision reads it again.
    if (before && after && JSON.stringify(before) !== JSON.stringify(after)) {
      void readMachine(opened);
      if ('agent' in entered) {
        void readEntered('agent');
      }
    }
    changed();
  };
  const follow = () => {
    if (stream || opened === undefined) {
      return;
    }
    const source = new EventSource('/api/machines');
    stream = source;
    source.addEventListener('message', event => {
      if (stream === source) {
        decide(JSON.parse(event.data).machines ?? []);
      }
    });
    source.addEventListener('error', () => {
      if (source.readyState === EventSource.CLOSED && stream === source) {
        stream = undefined;
        setTimeout(follow, RETRY_MS);
      }
    });
  };
  const unfollow = () => {
    stream?.close();
    stream = undefined;
    decisions = new Map();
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
      unfollow();
      changed();
      void read(number);
      void readMachine(number);
      follow();
    },
    shut: () => {
      opened = undefined;
      unfollow();
      changed();
    },
    refresh: () => {
      if (opened === undefined) {
        return;
      }
      return read(opened);
    },
    paint: (put, list, issues, live) => {
      // The mod's spawn runs after the loop accepts a start, so its refusal arrives later, on the issue's row (#2395).
      const spawnRefused = rowsOf(issues).find(({ number }) => number === opened)?.refusal;
      const shownRefusal = refused ?? (spawnRefused ? startFailed(opened, spawnRefused.kind) : undefined);
      const pullRequest = pullRequestKey();
      const opens =
        pullRequest && entered['pull-request'] ? { ...entered, 'pull-request': decidedOver(entered['pull-request'], decisions.get(pullRequest)) } : entered;
      const shownMachine = decidedOver(machine, decisions.get(`issue ${opened}`));
      put(
        `<hr class="rule" /><div class="issue-view">${viewHtml(detail, issues, live, failure, shownRefusal, shownMachine, { opened: opens, ready: changed })}</div>`,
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
