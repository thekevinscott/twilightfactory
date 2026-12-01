const BAND_WIDTH = 12;
// Each frame re-renders all of Pi's TUI; at 4 fps the CI suite ran 60% slower.
const FRAME_MS = 1000;

const DOTS = ["·", "•", "●"] as const;
// 256-colour greys, so small dots read lighter, as in print.
const INK = [242, 247, 253];
const MARKER = 159;

const grey = (shade: number, text: string) => `\x1b[38;5;${shade}m${text}\x1b[39m`;

// Tone is fixed to the dots, not the cells, so the whole pattern travels right one cell a frame.
// Three waves of unrelated lengths give clusters of large dots between runs of small ones.
const tone = (u: number) => (Math.sin(u * 0.45) + 0.9 * Math.sin(u * 1.7 + 0.4) + 0.5 * Math.sin(u * 0.17 + 2) + 2.4) / 5.2;

const dot = (x: number, frame: number) => {
  const size = Math.min(DOTS.length - 1, Math.max(0, Math.floor(tone(x - frame) * DOTS.length)));
  return grey(INK[size] ?? 0, DOTS[size] ?? "·");
};

interface Marker {
  text: string;
  age: number;
}

const markerDone = (marker: Marker) => marker.age > BAND_WIDTH + marker.text.length;

// A merge travels with the dots, at their speed.
const drawMarker = (cells: string[], marker: Marker) => {
  const start = marker.age - marker.text.length;
  for (const [i, char] of [...marker.text].entries()) {
    const x = start + i;
    if (x >= 0 && x < BAND_WIDTH) { cells[x] = `\x1b[1m${grey(MARKER, char)}\x1b[22m`; }
  }
};

const halftoneFrame = (frame: number, markers: Marker[]) => {
  const cells = Array.from({ length: BAND_WIDTH }, (_, x) => dot(x, frame));
  for (const marker of markers) { drawMarker(cells, marker); }
  return cells.join("");
};

// Merges that land while tf is not flowing wait at the left edge; only the latest few are kept.
const MAX_MARKERS = 3;

// One timer, running only while tf flows. Markers age only while it runs, so each passes through exactly once.
export const halftone = (onFrame: () => void) => {
  let frame = 0;
  let markers: Marker[] = [];
  let timer: NodeJS.Timeout | undefined;
  return {
    text: () => halftoneFrame(frame, markers),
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
