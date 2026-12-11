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
