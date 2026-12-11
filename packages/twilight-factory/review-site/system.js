import { escapeHtml, morph } from '/html.js';
import { countdown, runCountdowns, tickCountdowns } from './countdown.js';
import { mountPicking } from './system-drag.js';
import { machinesView } from './system-machines.js';
import { mainCard } from './system-main.js';
import { animate, snapshot, still } from './system-motion.js';
import { followSystem, readSystem } from './system-stream.js';

const NO_RIDERS = 'No open pull request rides it.';
const NO_TRAIN = 'No train is open.';

const empty = text => `<p class="empty">${text}</p>`;

const numbered = number => `#${number}`;

const span = (name, text) => `<span class="${name}">${escapeHtml(text)}</span>`;

const link = (url, inner, name = '') => `<a class="${name}" href="${escapeHtml(url)}" target="_blank" rel="noreferrer">${inner}</a>`;

// Bubbles drift out of step, each by its own number, so the queue never moves as one.
const DRIFT_STEPS = 7;
const DRIFT_STEP_S = 0.9;

// The system view's reason for a pull request no train holds yet.
const WAITING = 'waiting for the next train';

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
const issueCell = ({ number, title, url }) => {
  const parts = [link(url, escapeHtml(numbered(number)), 'issue'), span('title', title)];
  const drift = `--drift: -${(number % DRIFT_STEPS) * DRIFT_STEP_S}s`;
  return `<li class="cell working" data-issue="${number}" title="${escapeHtml(title)}" style="${drift}">${parts.join('')}</li>`;
};

const cells = list => `<ul class="riders">${list.map(cell).join('')}</ul>`;

const builtAt = at => (at ? span('built', new Date(at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })) : '');

// One build of a train's chain: its branch and pull request, when it was built, how it ended and what it became.
const build = ({ branch, number, builtAt: at, members, result, run, became }) => {
  const parts = [branch ? span('branch', branch) : '', number ? span('pull', numbered(number)) : '', builtAt(at)];
  parts.push(run ? link(run.url, escapeHtml(`${result}, run ${run.id}`), 'result') : span('result', result));
  if (members.length > 0) {
    parts.push(span('members', members.map(numbered).join(' ')));
  }
  if (became.length > 0) {
    parts.push(span('became', `became ${became.join(', ')}`));
  }
  return `<li>${parts.filter(Boolean).join(' ')}</li>`;
};

// Where a train came from, one line; opening it shows the chain from the first batch and who was left out (#2720).
const lineageOf = ({ origin, chain, leftOut }) => {
  const leftLine = ({ number, why }) => {
    const reason = span('why', `left out: ${why}`);
    return `<li>${span('pull', numbered(number))} ${reason}</li>`;
  };
  const left = leftOut.map(leftLine).join('');
  const rest = [`<ol class="chain">${chain.map(build).join('')}</ol>`, left ? `<ul class="left-out">${left}</ul>` : ''].join('');
  return `<details class="lineage"><summary>${span('origin', origin)}</summary>${rest}</details>`;
};

// What a running train's run is doing, else how it ended (#2574).
// It links the running job, else the run (#2724).
const lane = ({ branch, number, url, state, doing, runUrl, riders, lineage }) => {
  const shown = span('state', doing ?? state);
  const run = runUrl ? link(runUrl, shown, 'run') : `<span class="run">${shown}</span>`;
  const header = [link(url, escapeHtml(branch), 'branch'), span('pull', numbered(number)), run].join(' ');
  const body = riders.length > 0 ? cells(riders) : empty(NO_RIDERS);
  const from = lineage ? lineageOf(lineage) : '';
  return `<section class="lane" data-branch="${escapeHtml(branch)}" data-pull="${number}" data-state="${escapeHtml(state)}"><header>${header}</header>${from}${body}</section>`;
};

// The HTML never carries a reader's opened lineage, so morph alone would close it.
const morphKeepingLineages = (board, html) => {
  const opened = [...board.querySelectorAll('.lane:has(> details.lineage[open])')].map(each => each.dataset.branch);
  morph(board, html);
  for (const branch of opened) {
    board.querySelector(`.lane[data-branch="${CSS.escape(branch)}"] > details.lineage`)?.setAttribute('open', '');
  }
};

const RUNNERS_FULL = 'The runners are full: it starts once they have room.';

// Starts a train at once for the waiting pull requests, or the picked ones, as tf does on its own after 30 minutes
// (#2732). It heads the queue it starts, so it doesn't sit alone (#2872).
const startTrain = (apart, { asked = false, runnersFull = false } = {}) => {
  const waiting = apart.filter(({ reason }) => reason === WAITING).length;
  let why = runnersFull ? RUNNERS_FULL : '';
  if (waiting === 0) {
    why = 'No pull request is waiting for a train.';
  } else if (asked) {
    why = runnersFull ? `Asked. ${RUNNERS_FULL}` : 'Asked. The train is starting.';
  }
  const disabled = waiting === 0 || asked ? ' disabled' : '';
  const line = why ? `<p class="why">${escapeHtml(why)}</p>` : '';
  const hint = 'Starts the picked pull requests, else every waiting one. Shift-click or drag a box to pick; drag them onto the trains.';
  return `<div class="ask-train"><button type="button" class="start-train" title="${hint}"${disabled}>Start a train now</button>${line}</div>`;
};

// Columns are placed by the stylesheet: working, queued, trains, main left to right (#2210, #2568).
// The machines' diagrams sit below the lanes and scroll with them (#2534).
export const systemView = ({ lanes, apart, working = [], nextTrain, main, breaks, machines, counts }) => {
  const trains = (lanes.length > 0 ? lanes.map(lane).join('') : empty(NO_TRAIN)) + machinesView({ machines, counts });
  const queue = apart.length > 0 ? `<section class="apart" aria-label="Queued">${startTrain(apart, nextTrain)}${cells(apart)}</section>` : '';
  const shown = [`<div class="trains">${trains}</div>`, `<div class="queue">${queue}</div>`];
  if (working.length > 0) {
    shown.push(`<section class="working"><ul class="riders">${working.map(issueCell).join('')}</ul></section>`);
  }
  shown.push(mainCard(main, breaks));
  return shown.join('');
};

const MIN_SCALE = 0.5;
const MAX_SCALE = 3;
// A trackpad pinch arrives as a ctrl-wheel with small deltas, so it zooms faster per unit than a mouse wheel.
const WHEEL_RATE = 0.002;
const PINCH_RATE = 0.01;
const LINE_PX = 16;

const clamp = scale => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

// Pans and zooms `canvas` inside `view` like a Figma canvas. Pan and zoom live only on screen.
export const mountCanvas = view => {
  const canvas = Object.assign(document.createElement('div'), { className: 'canvas' });
  view.replaceChildren(canvas);
  let x = 0;
  let y = 0;
  let scale = 1;
  const draw = () => {
    canvas.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
  };
  const local = (clientX, clientY) => {
    const box = view.getBoundingClientRect();
    return { px: clientX - box.left, py: clientY - box.top };
  };
  const zoomAt = (px, py, wanted) => {
    const next = clamp(wanted);
    x = px - ((px - x) * next) / scale;
    y = py - ((py - y) * next) / scale;
    scale = next;
    draw();
  };

  view.addEventListener(
    'wheel',
    event => {
      event.preventDefault();
      const delta = event.deltaMode === 1 ? event.deltaY * LINE_PX : event.deltaY;
      const { px, py } = local(event.clientX, event.clientY);
      zoomAt(px, py, scale * Math.exp(-delta * (event.ctrlKey ? PINCH_RATE : WHEEL_RATE)));
    },
    { passive: false },
  );

  const pointers = new Map();
  let pinch;
  const spread = () => {
    const [a, b] = [...pointers.values()];
    return { distance: Math.hypot(a.x - b.x, a.y - b.y), mid: local((a.x + b.x) / 2, (a.y + b.y) / 2) };
  };
  view.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.target.closest('a, button')) {
      return;
    }
    event.preventDefault();
    view.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    pinch = pointers.size === 2 ? { ...spread(), scale } : undefined;
    view.classList.add('panning');
  });
  view.addEventListener('pointermove', event => {
    const last = pointers.get(event.pointerId);
    if (!last) {
      return;
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinch && pointers.size === 2) {
      const { distance, mid } = spread();
      x += mid.px - pinch.mid.px;
      y += mid.py - pinch.mid.py;
      pinch.mid = mid;
      zoomAt(mid.px, mid.py, (pinch.scale * distance) / pinch.distance);
      return;
    }
    x += event.clientX - last.x;
    y += event.clientY - last.y;
    draw();
  });
  const release = event => {
    pointers.delete(event.pointerId);
    pinch = undefined;
    if (pointers.size === 0) {
      view.classList.remove('panning');
    }
  };
  view.addEventListener('pointerup', release);
  view.addEventListener('pointercancel', release);
  draw();
  return canvas;
};

// The first read draws the tab; the loop's stream then sends each change, with no poll (#2536).
// The tab is a fixed layout that fills its width, with no pan or zoom (#2633); only the lanes scroll.
export const mountSystem = view => {
  const main = Object.assign(document.createElement('div'), { className: 'board' });
  view.replaceChildren(main);
  // An unchanged answer leaves the DOM alone, so an update never detaches the elements a reader or a test is holding.
  let drawn;
  // A drag in progress holds the board still.
  let held = false;
  const show = text => {
    drawn = undefined;
    main.replaceChildren(Object.assign(document.createElement('p'), { className: 'empty', textContent: text }));
  };
  // The stream sends only changes, so one that came during a drag is drawn when it ends.
  let latest;
  const draw = body => {
    latest = body;
    const html = systemView(body);
    if (html !== drawn && !held) {
      const before = drawn === undefined || still() ? undefined : snapshot(main);
      morphKeepingLineages(main, html);
      tickCountdowns(main);
      drawn = html;
      picking.mark();
      if (before) {
        animate(main, before);
      }
    }
  };
  const load = async () => {
    const body = await readSystem();
    // The stream may have drawn something newer while this read was out.
    if (drawn === undefined) {
      draw(body);
    }
  };
  const ask = async (pulls, near) => {
    const query = pulls.length > 0 ? `?pulls=${pulls.join(',')}` : '';
    const answer = await fetch(`/api/train/start${query}`, { method: 'POST' }).catch(() => undefined);
    if (!answer?.ok) {
      const body = await answer?.json().catch(() => ({}));
      const why = body?.error ?? `the loop answered ${answer?.status ?? 'nothing'}`;
      near()?.after(Object.assign(document.createElement('p'), { className: 'why', textContent: `Couldn't ask: ${why}` }));
      return false;
    }
    await readSystem()
      .then(draw)
      .catch(error => show(error.message));
    return true;
  };
  const picking = mountPicking(main, {
    onHold: on => {
      held = on;
      if (!on && latest) {
        draw(latest);
      }
    },
    onDrop: pulls => ask(pulls, () => main.querySelector('button.start-train')),
  });
  main.addEventListener('click', async event => {
    const button = event.target.closest('button.start-train');
    if (!button || button.disabled) {
      return;
    }
    button.disabled = true;
    if (!(await ask(picking.picked(), () => button))) {
      button.disabled = false;
    }
  });
  load().catch(error => {
    if (drawn === undefined) {
      show(error.message);
    }
  });
  followSystem(draw);
  runCountdowns(main);
};
