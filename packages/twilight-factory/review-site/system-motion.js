// The system canvas's motion (#2213). Every move plays a change between two answers from /api/system; nothing here is
// kept past the screen.

const SLIDE_MS = 900;
const GROW_MS = 600;
const LAND_MS = 1200;
const SPLIT_MS = 900;
const EASE = 'cubic-bezier(0.45, 0, 0.25, 1)';
const CELLS = 'ul li.cell[data-pull]';
const LANES = '.trains > section.lane';

export const still = () => globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Boxes in the canvas's own units, so they hold at any pan and zoom.
const measure = canvas => {
  const origin = canvas.getBoundingClientRect();
  const scale = origin.width / (canvas.offsetWidth || 1) || 1;
  return element => {
    const found = element.getBoundingClientRect();
    return { x: (found.left - origin.left) / scale, y: (found.top - origin.top) / scale, width: found.width / scale, height: found.height / scale };
  };
};

const placed = (canvas, selector) => new Map([...canvas.querySelectorAll(selector)].map(element => [element.dataset.pull, element]));

// Where each circle and train card sits before a redraw, with a copy of each card: the redraw morphs cards in place, so a
// gone card's element may by then show another train.
export const snapshot = canvas => {
  const at = measure(canvas);
  const boxes = selector => new Map([...placed(canvas, selector)].map(([id, element]) => [id, { element: element.cloneNode(true), box: at(element) }]));
  return { cells: boxes(CELLS), lanes: boxes(LANES) };
};

// A copy that lives on the canvas above the layout, so it can move anywhere without pushing anything.
const float = (canvas, element, at) => {
  const copy = element.cloneNode(true);
  copy.classList.add('flight');
  Object.assign(copy.style, { left: `${at.x}px`, top: `${at.y}px`, width: `${at.width}px`, height: `${at.height}px` });
  canvas.prepend(copy);
  return copy;
};

const done = (animation, then) => {
  animation.finished.then(then, then);
};

const grow = element => {
  element.animate(
    [
      { height: '0px', opacity: 0 },
      { height: `${element.offsetHeight}px`, opacity: 1 },
    ],
    { duration: GROW_MS, easing: EASE },
  );
};

// A green train slides into main's card; a failed one slides down out of the way of its fix trains; any other fades.
const leaving = (from, state, landing) => {
  if (state === 'passed' && landing) {
    const to = `translate(${landing.x - from.x}px, ${landing.y - from.y}px) scale(${Math.min(1, landing.width / from.width)})`;
    const frames = [
      { transform: 'none', opacity: 1 },
      { transform: to, opacity: 1, offset: 0.8 },
      { transform: to, opacity: 0 },
    ];
    return { frames, duration: LAND_MS };
  }
  if (state === 'failed') {
    const frames = [
      { transform: 'none', opacity: 1 },
      { transform: `translateY(${from.height}px)`, opacity: 0 },
    ];
    return { frames, duration: SPLIT_MS };
  }
  return { frames: [{ opacity: 1 }, { opacity: 0 }], duration: SPLIT_MS };
};

const leave = (canvas, { element, box }, open, landing) => {
  const ghost = float(canvas, element, box);
  // Circles still open fly on their own; the ones that merged ride the card out.
  for (const rider of ghost.querySelectorAll('li.cell')) {
    if (open.has(rider.dataset.pull)) {
      rider.remove();
    }
  }
  const { frames, duration } = leaving(box, element.dataset.state, landing);
  done(ghost.animate(frames, { duration, easing: EASE }), () => ghost.remove());
};

const arrive = element => {
  element.animate(
    [
      { opacity: 0, scale: '0.4' },
      { opacity: 1, scale: '1' },
    ],
    { duration: GROW_MS, easing: EASE, delay: GROW_MS / 2, fill: 'backwards' },
  );
};

// The circle waits hidden at its new place while a copy flies there over whatever grows or goes meanwhile.
const fly = (canvas, element, from, to) => {
  const flight = float(canvas, element, to);
  element.style.visibility = 'hidden';
  const slide = flight.animate([{ transform: `translate(${from.x - to.x}px, ${from.y - to.y}px)` }, { transform: 'none' }], {
    duration: SLIDE_MS,
    easing: EASE,
  });
  done(slide, () => {
    flight.remove();
    element.style.visibility = '';
  });
};

// Plays the change from `before` to what the canvas holds now: circles fly to their new places, a gone train lands on
// main or slides down, and a new train grows in.
export const animate = (canvas, before) => {
  const at = measure(canvas);
  const cells = placed(canvas, CELLS);
  const lanes = placed(canvas, LANES);
  const main = canvas.querySelector('section.main');
  // Read before anything grows: a growing card moves what sits below it only while it grows.
  const after = new Map([...cells].map(([id, element]) => [id, at(element)]));
  const landing = main ? at(main) : undefined;

  for (const [id, element] of lanes) {
    if (!before.lanes.has(id)) {
      grow(element);
    }
  }
  for (const [id, gone] of before.lanes) {
    if (!lanes.has(id)) {
      leave(canvas, gone, cells, landing);
    }
  }
  for (const [id, element] of cells) {
    const from = before.cells.get(id)?.box;
    const to = after.get(id);
    if (!from) {
      arrive(element);
    } else if (Math.hypot(from.x - to.x, from.y - to.y) >= 1) {
      fly(canvas, element, from, to);
    }
  }
};
