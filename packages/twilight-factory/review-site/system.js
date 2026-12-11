import { escapeHtml, morph } from '/html.js';
import { runCountdowns, tickCountdowns } from './countdown.js';
import { mountPicking } from './system-drag.js';
import { empty } from './system-html.js';
import { cells, issueCell, ridersOf, WAITING, why as whyOf } from './system-lanes.js';
import { machinesView } from './system-machines.js';
import { mainCard } from './system-main.js';
import { animate, snapshot, still } from './system-motion.js';
import { followSystem, readSystem } from './system-stream.js';
import { trainsOf } from './system-trains.js';

const NO_TRAIN = 'No train is open.';

// The HTML never carries a reader's opened lineage, so morph alone would close it. A split's family card has one too.
const CARDS = '.lane, .family';
const cardKey = card => `${card.className} ${card.dataset.branch ?? ''} ${card.dataset.pull}`;
const morphKeepingLineages = (board, html) => {
  const opened = new Set([...board.querySelectorAll(CARDS)].filter(card => card.querySelector(':scope > details.lineage[open]')).map(cardKey));
  morph(board, html);
  for (const card of board.querySelectorAll(CARDS)) {
    if (opened.has(cardKey(card))) {
      card.querySelector(':scope > details.lineage')?.setAttribute('open', '');
    }
  }
};

const RUNNERS_FULL = 'The runners are full: it starts once they have room.';

// Starts a train at once for the waiting pull requests, or the picked ones, as tf does on its own after 30 minutes
// (#2732). It heads the queue it starts, so it doesn't sit alone (#2872).
// With none waiting, the line counts the circles drawn beside it by the word each shows, so it can't contradict them (#3316).
const noneCanRide = apart => {
  const counts = new Map();
  for (const { reason = '' } of apart) {
    const word = whyOf(reason);
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  const named = [...counts].map(([word, count]) => `${count} ${word}`);
  return `None can ride a train: ${named.join(', ')}.`;
};

const startTrain = (apart, { asked = false, runnersFull = false } = {}) => {
  const waiting = apart.filter(({ reason }) => reason === WAITING).length;
  let why = runnersFull ? RUNNERS_FULL : '';
  if (waiting === 0) {
    why = noneCanRide(apart);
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
export const systemView = ({ lanes, apart, working = [], nextTrain, main, machines, counts }, ready = () => undefined) => {
  const trains = (lanes.length > 0 ? trainsOf(lanes, ridersOf) : empty(NO_TRAIN)) + machinesView({ machines, counts }, ready);
  const queue = apart.length > 0 ? `<section class="apart" aria-label="Queued">${startTrain(apart, nextTrain)}${cells(apart)}</section>` : '';
  const shown = [`<div class="trains">${trains}</div>`, `<div class="queue">${queue}</div>`];
  if (working.length > 0) {
    shown.push(`<section class="working"><ul class="riders">${working.map(issueCell).join('')}</ul></section>`);
  }
  shown.push(mainCard(main));
  return shown.join('');
};

// The first read draws the tab; the loop's one stream, `/api/machines`, then sends each change, with no poll (#2536, #2701).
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
  // The loop's first view can take many seconds to build, and an empty board until then reads as a broken page (#3225),
  // so the board shows its lanes' shape until it arrives (#3326).
  main.innerHTML = `<div class="skeleton" aria-busy="true" aria-label="loading">${'<div class="bone lane"></div>'.repeat(4)}</div>`;
  // The stream sends only changes, so one that came during a drag is drawn when it ends.
  let latest;
  const draw = body => {
    latest = body;
    const html = systemView(body, () => draw(latest));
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
    const agent = event.target.closest('button[data-agent]');
    if (agent) {
      globalThis.dispatchEvent(new CustomEvent('tf:agent', { detail: agent.dataset.agent }));
      return;
    }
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
