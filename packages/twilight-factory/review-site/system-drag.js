// Picking queued pull requests and dragging them onto a new train (#2872). The picks live only on screen.

const DRAG_PX = 4;
const PICKABLE = 'section.apart li.cell[data-waiting]';

const numberOf = cell => Number(cell.dataset.pull);

const within = (box, x, y) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;

const overlaps = (a, b) => a.left <= b.right && b.left <= a.right && a.top <= b.bottom && b.top <= a.bottom;

const floating = className => {
  const element = Object.assign(document.createElement('div'), { className });
  document.body.append(element);
  return element;
};

// `onHold` pauses the board's redraws while a drag is on it; `onDrop` gets the numbers dropped on the new train.
export const mountPicking = (board, { onHold, onDrop }) => {
  let picked = new Set();
  let gesture;
  let swallowClick = false;

  const mark = () => {
    const shown = new Set();
    for (const cell of board.querySelectorAll(PICKABLE)) {
      shown.add(numberOf(cell));
      cell.setAttribute('aria-selected', String(picked.has(numberOf(cell))));
    }
    picked = new Set([...picked].filter(number => shown.has(number)));
  };

  const zone = () => board.querySelector('.trains > .new-train');

  const showZone = over => {
    const trains = board.querySelector('.trains');
    if (!trains || over === Boolean(zone())) {
      return;
    }
    if (!over) {
      zone().remove();
      return;
    }
    const numbers = [...picked].toSorted((a, b) => a - b).map(number => `#${number}`);
    const section = Object.assign(document.createElement('section'), { className: 'new-train' });
    section.setAttribute('aria-label', 'New train');
    section.append(Object.assign(document.createElement('header'), { textContent: 'new train' }));
    section.append(Object.assign(document.createElement('p'), { textContent: numbers.join(' ') }));
    trains.prepend(section);
    trains.scrollTop = 0;
  };

  const overTrains = (x, y) => {
    const trains = board.querySelector('.trains');
    return Boolean(trains) && within(trains.getBoundingClientRect(), x, y);
  };

  const drag = (event, current) => {
    if (!current.moved) {
      if (Math.hypot(event.clientX - current.x, event.clientY - current.y) < DRAG_PX) {
        return;
      }
      current.moved = true;
      board.setPointerCapture(event.pointerId);
      if (!picked.has(numberOf(current.cell))) {
        picked = new Set([numberOf(current.cell)]);
        mark();
      }
      onHold(true);
      current.ghost = floating('pick-ghost');
      current.ghost.textContent = [...picked]
        .toSorted((a, b) => a - b)
        .map(number => `#${number}`)
        .join(' ');
    }
    document.getSelection()?.removeAllRanges();
    Object.assign(current.ghost.style, { left: `${event.clientX + 12}px`, top: `${event.clientY + 12}px` });
    showZone(overTrains(event.clientX, event.clientY));
  };

  const box = (event, current) => {
    const rect = {
      left: Math.min(current.x, event.clientX),
      right: Math.max(current.x, event.clientX),
      top: Math.min(current.y, event.clientY),
      bottom: Math.max(current.y, event.clientY),
    };
    current.moved ||= Math.hypot(event.clientX - current.x, event.clientY - current.y) >= DRAG_PX;
    current.marquee ??= floating('pick-box');
    Object.assign(current.marquee.style, {
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.right - rect.left}px`,
      height: `${rect.bottom - rect.top}px`,
    });
    const caught = [...board.querySelectorAll(PICKABLE)].filter(cell => overlaps(rect, cell.getBoundingClientRect())).map(numberOf);
    picked = new Set([...current.base, ...caught]);
    mark();
  };

  board.addEventListener('dragstart', event => {
    if (event.target.closest?.('section.apart')) {
      event.preventDefault();
    }
  });

  board.addEventListener('pointerdown', event => {
    swallowClick = false;
    if (event.button !== 0) {
      return;
    }
    const cell = event.target.closest(PICKABLE);
    if (cell && !event.shiftKey) {
      gesture = { kind: 'drag', cell, x: event.clientX, y: event.clientY, moved: false };
    } else if (!(cell || event.target.closest('a, button, .trains, .main'))) {
      event.preventDefault();
      board.setPointerCapture(event.pointerId);
      gesture = { kind: 'box', base: event.shiftKey ? new Set(picked) : new Set(), x: event.clientX, y: event.clientY, moved: false };
    }
  });

  board.addEventListener('pointermove', event => {
    if (gesture?.kind === 'drag') {
      drag(event, gesture);
    } else if (gesture?.kind === 'box') {
      box(event, gesture);
    }
  });

  const finish = (event, cancelled) => {
    const current = gesture;
    gesture = undefined;
    if (!current) {
      return;
    }
    current.marquee?.remove();
    current.ghost?.remove();
    swallowClick = current.moved;
    if (current.kind === 'box' && !current.moved && current.base.size === 0) {
      picked.clear();
      mark();
    }
    if (current.kind !== 'drag' || !current.moved) {
      return;
    }
    const dropped = !cancelled && Boolean(zone()) && overTrains(event.clientX, event.clientY);
    const numbers = [...picked].toSorted((a, b) => a - b);
    showZone(false);
    if (dropped) {
      picked.clear();
      mark();
    }
    onHold(false);
    if (dropped) {
      onDrop(numbers);
    }
  };
  board.addEventListener('pointerup', event => finish(event, false));
  board.addEventListener('pointercancel', event => finish(event, true));

  // Capturing, so a shift-click or the end of a drag never opens the circle's link.
  board.addEventListener(
    'click',
    event => {
      if (swallowClick) {
        swallowClick = false;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const cell = event.target.closest(PICKABLE);
      if (!(cell && event.shiftKey)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const number = numberOf(cell);
      if (!picked.delete(number)) {
        picked.add(number);
      }
      mark();
    },
    true,
  );

  return { mark, picked: () => [...picked].toSorted((a, b) => a - b) };
};
