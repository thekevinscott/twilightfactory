/**
 * Specs wait on what they stand in for: a log line, a route's answer, a file or a pane's text, never a set number of
 * milliseconds (#3658). A fixed wait is either too short on a loaded runner, so the spec flakes, or too long everywhere
 * else, so the suite is slow. This fails on any `sleep(...)`, delay from `node:timers/promises`, `setTimeout(resolve, ...)`,
 * `waitForTimeout(...)` or shell `sleep N; done` poll under `tests/`, outside the few listed below with the reason no event
 * exists to wait on.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const self = path.relative(root, fileURLToPath(import.meta.url));

const WAITS = [
  /\bsleep\(/,
  /['"](?:node:)?timers\/promises['"]/,
  /\bsetTimeout\(\s*(?:resolve|\(\)\s*=>\s*resolve\b)/,
  /\bwaitForTimeout\(/,
  /\bsleep\s+[\d.]+\s*;\s*done\b/,
];

// Waits that measure a window, or sit out a grace nothing on screen marks. Each entry is a file and a piece of the line.
const ALLOWED: { file: string; line: string; why: string }[] = [
  { file: 'tests/budget/idle-calls.test.ts', line: 'timers/promises', why: 'counts calls over a set window' },
  { file: 'tests/budget/idle-calls.test.ts', line: 'sleep(WARM_UP_MS)', why: 'the window starts once startup reads are done' },
  { file: 'tests/budget/idle-calls.test.ts', line: 'sleep(MEASURED_MS)', why: 'the measured window itself' },
  { file: 'tests/budget/memory.test.ts', line: 'timers/promises', why: 'samples memory over a set window' },
  { file: 'tests/budget/memory.test.ts', line: 'sleep(WARM_UP_MS)', why: 'the window starts once startup is done' },
  { file: 'tests/budget/memory.test.ts', line: 'sleep(SAMPLE_MS)', why: 'the gap between samples' },
  { file: 'tests/budget/system-tab.test.ts', line: 'timers/promises', why: 'counts calls over set windows' },
  { file: 'tests/budget/system-tab.test.ts', line: 'sleep(QUIET_MS)', why: 'a window with no new request is what quiet means' },
  { file: 'tests/budget/system-tab.test.ts', line: 'sleep(IDLE_MS)', why: 'the idle window itself' },
  { file: 'tests/budget/system-tab.test.ts', line: 'sleep(POLL_GAP_MS)', why: "a tab's gap between polls" },
  { file: 'tests/claude-code.ts', line: 'timers/promises', why: "clickable sits out Claude Code's mount settle" },
  { file: 'tests/claude-code.ts', line: 'export const clickable', why: "Claude Code's mountSettleMs shows on no screen" },
  { file: 'tests/specs/merging/delivery/agent-end.test.ts', line: 'timers/promises', why: 'tf marks no armed agent-end watch' },
  { file: 'tests/specs/merging/delivery/agent-end.test.ts', line: 'sleep(1000)', why: 'tf marks no armed agent-end watch' },
  { file: 'tests/specs/reliability/run/state-no-reads.test.ts', line: 'timers/promises', why: 'tf marks no end of its startup polls' },
  { file: 'tests/specs/reliability/run/state-no-reads.test.ts', line: 'sleep(quiet)', why: 'tf marks no end of its startup polls' },
  { file: 'tests/specs/reliability/run/pause-resume.test.ts', line: 'timers/promises', why: 'a paused loop marks nothing' },
  { file: 'tests/specs/reliability/run/pause-resume.test.ts', line: 'sleep(3000)', why: 'no tick over a window is what paused means' },
  { file: 'tests/specs/reliability/tf-mod-large-repo.test.ts', line: 'setTimeout(resolve, 3000)', why: 'the mod marks no drawn state read' },
  { file: 'tests/dialog-grace.ts', line: 'setTimeout(resolve, GRACE_MS)', why: "Claude Code's dialog grace shows on no screen" },
];

const sources = () =>
  readdirSync(path.join(root, 'tests'), { recursive: true, encoding: 'utf8' })
    .filter(file => /\.(?:m?[jt]s|sh)$/.test(file) && !file.includes('node_modules'))
    .map(file => path.join('tests', file))
    .filter(file => file !== self);

const allowed = (file: string, line: string) => ALLOWED.some(entry => entry.file === file && line.includes(entry.line));

const comment = (line: string) => /^\s*(?:\/\/|\*|\/\*)/.test(line);

/** No file under tests/ waits a fixed time, except the listed windows and graces, so every wait ends on the event it is for. */
test('No spec or helper under tests/ waits a fixed number of milliseconds', () => {
  const offenders = sources().flatMap(file =>
    readFileSync(path.join(root, file), 'utf8')
      .split('\n')
      .map((line, index) => ({ line, at: `${file}:${index + 1}: ${line.trim()}` }))
      .filter(({ line }) => !comment(line) && WAITS.some(wait => wait.test(line)))
      .filter(({ line }) => !allowed(file, line))
      .map(({ at }) => at),
  );
  expect(offenders).toEqual([]);
});
