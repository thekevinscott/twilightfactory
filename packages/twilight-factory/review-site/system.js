import { escapeHtml } from '/html.js';
import { animate, snapshot, still } from './system-motion.js';

const NO_RIDERS = 'No open pull request rides it.';
const NO_TRAIN = 'No train is open.';

const empty = text => `<p class="empty">${text}</p>`;

const numbered = number => `#${number}`;

const span = (name, text) => `<span class="${name}">${escapeHtml(text)}</span>`;

const link = (url, inner, name = '') => `<a class="${name}" href="${escapeHtml(url)}" target="_blank" rel="noreferrer">${inner}</a>`;

// Bubbles drift out of step, each by its own number, so the queue never moves as one.
const DRIFT_STEPS = 7;
const DRIFT_STEP_S = 0.9;

// A circle: its issue's number over a PR button, or its own number when it has no issue, with the title and why it
// waits in the hover (#2213, #2571).
const cell = ({ number, title, url, issue, culprit, reason }) => {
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
  const names = ['cell', issue ? 'paired' : '', culprit ? 'culprit' : ''].filter(Boolean).join(' ');
  const hint = [title, reason].filter(Boolean).join(': ');
  const drift = `--drift: -${(number % DRIFT_STEPS) * DRIFT_STEP_S}s`;
  return `<li class="${names}" data-pull="${number}" title="${escapeHtml(hint)}" style="${drift}">${parts.join('')}</li>`;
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

// As `tf throughput` prints a gap.
const gap = minutes => {
  if (minutes === null) {
    return '-';
  }
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
};

const KINDS = ['merges', 'issues', 'lines', 'gap'];

const th = text => `<th>${text}</th>`;

// What `tf throughput` prints, newest day first (#2826).
const throughputTable = days => {
  if (!days || days.length === 0) {
    return '';
  }
  const header = ['day', ...KINDS].map(th).join('');
  const row = day => {
    const values = [day.merges, day.issues, day.lines, gap(day.medianGapMinutes)];
    const counts = KINDS.map((kind, index) => `<td data-kind="${kind}">${escapeHtml(String(values[index]))}</td>`).join('');
    return `<tr data-day="${escapeHtml(day.day)}"><td>${escapeHtml(day.day.slice(5))}</td>${counts}</tr>`;
  };
  return `<table class="throughput"><tr>${header}</tr>${days.toReversed().map(row).join('')}</table>`;
};

// How often pull requests broke trains over the last day (#2817).
const BREAKS = [
  ['rode', 'rode'],
  ['culprits', 'culprits'],
  ['failed', 'trains failed'],
];

const breaksList = breaks => {
  if (!breaks) {
    return '';
  }
  const rows = BREAKS.map(([kind, label]) => `<div data-kind="${kind}"><dt>${label}</dt><dd>${Number(breaks[kind])}</dd></div>`);
  const period = span('period', `last ${Number(breaks.hours)}h`);
  return `<div class="breaks">${period}<dl>${rows.join('')}</dl></div>`;
};

// Main's state as tf's pane shows it (#2408); under trains that is always passing (#1924).
const mainCard = (main, days, breaks) => {
  const health = main ? `<p>${span('health', main.label)}</p>` : '';
  const tone = main?.tone ? ` data-tone="${escapeHtml(main.tone)}"` : '';
  return `<section class="main"${tone}><h2>main</h2>${health}${throughputTable(days)}${breaksList(breaks)}</section>`;
};

// The system view's reason for a pull request no train holds yet.
const WAITING = 'waiting for the next train';
const RUNNERS_FULL = 'The runners are full: it starts once they have room.';

// Starts a train at once for the waiting pull requests, as tf does on its own after 30 minutes (#2732).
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
  return `<section class="ask-train"><button type="button" class="start-train"${disabled}>Start a train now</button>${line}</section>`;
};

// Columns are placed by the stylesheet: queued, trains, main left to right (#2210).
export const systemView = ({ lanes, apart, nextTrain, main, throughput, breaks }) => {
  const trains = lanes.length > 0 ? lanes.map(lane).join('') : empty(NO_TRAIN);
  const queue = [startTrain(apart, nextTrain)];
  if (apart.length > 0) {
    queue.push(`<section class="apart" aria-label="Queued">${cells(apart)}</section>`);
  }
  const shown = [`<div class="trains">${trains}</div>`, `<div class="queue">${queue.join('')}</div>`];
  shown.push(mainCard(main, throughput, breaks));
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

// A redraw keeps the lanes scrolled where the reader left them, and each opened lineage open.
const redraw = (board, html) => {
  const scrolled = board.querySelector('.trains')?.scrollTop ?? 0;
  const opened = new Set([...board.querySelectorAll('.lane:has(> details.lineage[open])')].map(each => each.dataset.branch));
  board.innerHTML = html;
  const trains = board.querySelector('.trains');
  if (trains) {
    trains.scrollTop = scrolled;
  }
  for (const each of board.querySelectorAll('.lane')) {
    if (opened.has(each.dataset.branch)) {
      each.querySelector(':scope > details.lineage')?.setAttribute('open', '');
    }
  }
};

// A browser shuts an EventSource for good on the 503 the review server answers while tf's loop restarts (#2265).
const RETRY_MS = 3000;

// The first read draws the tab; the loop's stream then sends each change, with no poll (#2536).
// The tab is a fixed layout that fills its width, with no pan or zoom (#2633); only the lanes scroll.
export const mountSystem = view => {
  const main = Object.assign(document.createElement('div'), { className: 'board' });
  view.replaceChildren(main);
  // An unchanged answer leaves the DOM alone, so an update never detaches the elements a reader or a test is holding.
  let drawn;
  const show = text => {
    drawn = undefined;
    main.replaceChildren(Object.assign(document.createElement('p'), { className: 'empty', textContent: text }));
  };
  const draw = body => {
    const html = systemView(body);
    if (html !== drawn) {
      const before = drawn === undefined || still() ? undefined : snapshot(main);
      redraw(main, html);
      drawn = html;
      if (before) {
        animate(main, before);
      }
    }
  };
  const read = async () => {
    const answer = await fetch('/api/system');
    const body = await answer.json();
    if (!answer.ok) {
      throw new Error(body.error ?? `the system view answered ${answer.status}`);
    }
    return body;
  };
  const load = async () => {
    const body = await read();
    // The stream may have drawn something newer while this read was out.
    if (drawn === undefined) {
      draw(body);
    }
  };
  const follow = () => {
    const changes = new EventSource('/api/system/stream');
    changes.addEventListener('message', event => draw(JSON.parse(event.data)));
    changes.addEventListener('error', () => {
      if (changes.readyState === EventSource.CLOSED) {
        setTimeout(follow, RETRY_MS);
      }
    });
  };
  main.addEventListener('click', async event => {
    const button = event.target.closest('button.start-train');
    if (!button || button.disabled) {
      return;
    }
    button.disabled = true;
    const answer = await fetch('/api/train/start', { method: 'POST' }).catch(() => undefined);
    if (!answer?.ok) {
      const body = await answer?.json().catch(() => ({}));
      button.disabled = false;
      const why = body?.error ?? `the loop answered ${answer?.status ?? 'nothing'}`;
      button.after(Object.assign(document.createElement('p'), { className: 'why', textContent: `Couldn't ask: ${why}` }));
      return;
    }
    await read()
      .then(draw)
      .catch(error => show(error.message));
  });
  load().catch(error => {
    if (drawn === undefined) {
      show(error.message);
    }
  });
  follow();
};
