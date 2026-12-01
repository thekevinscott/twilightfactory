const RIVER_WIDTH = 12;
// Each frame re-renders all of Pi's TUI; at 4 fps the CI suite ran 60% slower.
const FRAME_MS = 1000;

const WAVES = ["▁", "▂", "▃"] as const;
// 256-colour blues, dark to light.
const WATER = [17, 18, 19];
const BITS = [26, 32, 39, 45];
const MARKER = 159;

// Each bit drifts at its own speed, in cells per frame, so the band never moves in lockstep.
const bits = [
  { speed: 0.9, offset: 0, value: 0 },
  { speed: 1.4, offset: 5, value: 1 },
  { speed: 1.75, offset: 9, value: 1 },
  { speed: 1.15, offset: 14, value: 0 },
];
const LOOP = RIVER_WIDTH + 6;
const MARKER_SPEED = 1.5;

const blue = (shade: number, text: string) => `\x1b[38;5;${shade}m${text}\x1b[39m`;

// Two waves at different speeds, so the surface swells rather than scrolls.
const height = (x: number, frame: number) => (Math.sin(x * 0.9 - frame * 1.1) + 0.6 * Math.sin(x * 0.37 + frame * 0.6) + 1.6) / 3.2;

const level = (h: number, steps: number) => Math.min(steps - 1, Math.max(0, Math.floor(h * steps)));

interface Marker {
  text: string;
  age: number;
}

const markerDone = (marker: Marker) => marker.age * MARKER_SPEED > RIVER_WIDTH + marker.text.length;

const water = (x: number, frame: number) => {
  const h = height(x, frame);
  return blue(WATER[level(h, WATER.length)] ?? 0, WAVES[level(h, WAVES.length)] ?? "▁");
};

const drawBits = (cells: string[], frame: number) => {
  for (const bit of bits) {
    const travelled = bit.offset + bit.speed * frame;
    const x = Math.floor(travelled % LOOP);
    if (x < RIVER_WIDTH) {
      // A bit flips each time it comes round again.
      const value = (bit.value + Math.floor(travelled / LOOP)) % 2;
      cells[x] = blue(BITS[level(height(x, frame), BITS.length)] ?? 0, String(value));
    }
  }
};

// Calm water on either side, so a passing bit never reads as part of the number.
const drawMarker = (cells: string[], marker: Marker) => {
  const start = Math.floor(marker.age * MARKER_SPEED) - marker.text.length - 1;
  for (const [i, char] of [WAVES[0], ...marker.text, WAVES[0]].entries()) {
    const x = start + i;
    if (x >= 0 && x < RIVER_WIDTH) { cells[x] = char === WAVES[0] ? blue(WATER[0] ?? 0, char) : `\x1b[1m${blue(MARKER, char)}\x1b[22m`; }
  }
};

const riverFrame = (frame: number, markers: Marker[]) => {
  const cells = Array.from({ length: RIVER_WIDTH }, (_, x) => water(x, frame));
  drawBits(cells, frame);
  for (const marker of markers) { drawMarker(cells, marker); }
  return cells.join("");
};

// Merges that land while tf is not flowing wait at the mouth; only the latest few are kept.
const MAX_MARKERS = 3;

// One timer, running only while tf flows. Markers age only while it runs, so each drifts through exactly once.
export const river = (onFrame: () => void) => {
  let frame = 0;
  let markers: Marker[] = [];
  let timer: NodeJS.Timeout | undefined;
  return {
    text: () => riverFrame(frame, markers),
    flow: (on: boolean) => {
      if (!on) {
        clearInterval(timer);
        timer = undefined;
        return;
      }
      timer ??= setInterval(() => {
        frame += 1;
        markers = markers.map(marker => ({ ...marker, age: marker.age + 1 })).filter(marker => !markerDone(marker));
        onFrame();
      }, FRAME_MS).unref();
    },
    merged: (number: number) => {
      markers = [...markers, { text: `#${number}`, age: 0 }].slice(-MAX_MARKERS);
      onFrame();
    },
  };
};
