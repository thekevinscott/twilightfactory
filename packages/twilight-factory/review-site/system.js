import { escapeHtml } from '/html.js';
import { runCountdowns, tickCountdowns } from './countdown.js';
import { empty } from './system-html.js';
import { cells, lane } from './system-lanes.js';
import { mainCard } from './system-main.js';
import { animate, snapshot, still } from './system-motion.js';
import { followSystem, readSystem } from './system-stream.js';

const NO_TRAIN = 'No train is open.';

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

// A redraw keeps the lanes scrolled where the reader left them.
const redraw = (board, html) => {
  const scrolled = board.querySelector('.trains')?.scrollTop ?? 0;
  board.innerHTML = html;
  const trains = board.querySelector('.trains');
  if (trains) {
    trains.scrollTop = scrolled;
  }
};

// The first read draws the tab; the stream then sends each change (#2536).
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
      tickCountdowns(main);
      drawn = html;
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
    await readSystem()
      .then(draw)
      .catch(error => show(error.message));
  });
  load().catch(error => {
    if (drawn === undefined) {
      show(error.message);
    }
  });
  followSystem(draw);
  runCountdowns(main);
};
