/**
 * The mod pane reads its snapshot from tf's loop at /pane, the one read the review site's browser copy draws from, so a
 * part added to one can't be missing from the other (#2111). Its fake tf answers only `tf pane --json`.
 */
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { vi } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const COLS = 200;

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const state = {
  repo: 'thekevinscott/twilightfactory',
  main: { state: 'GO', label: 'tests due', tone: 'blue' },
  issues: [{ number: 7, title: 'One read', state: 'open', status: 'UNCLAIMED', pullRequests: [] }],
};

const agents = [{ name: 'nightly', cron: '0 3 * * *', next: '2026-12-10T03:00:00.000Z' }];

// `tf pane --json` prints the state, the settings and the scheduled agents in one answer; every other command fails.
const tfAnsweringPane = () => {
  const pkg = mkdtempSync(path.join(tmpdir(), 'tf-pane-read-'));
  cpSync(mod, path.join(pkg, 'mod'), { recursive: true });
  mkdirSync(path.join(pkg, 'dist'));
  const body = `JSON.stringify({ state: { ...${JSON.stringify(state)}, builtAt: new Date().toISOString() }, settings: {}, agents: ${JSON.stringify(agents)} })`;
  writeFileSync(path.join(pkg, 'dist/cli.js'), `if (process.argv[2] === 'pane') { process.stdout.write(${body}); } else { process.exit(1); }\n`);
  return path.join(pkg, 'mod');
};

type Term = ReturnType<typeof startClaude>;

const start = async (terminal: Parameters<typeof startClaude>[0]) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod: tfAnsweringPane(), env, cols: COLS, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  return term;
};

// The focus ring draws its element in reverse video.
const ringed = (term: Term) => () =>
  Array.from({ length: 40 }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: COLS }, (__, col) => term._getCharAt(row, col))
      .filter(cell => cell.reverse)
      .map(cell => cell.data)
      .join(''),
  );

const ringHolds = (term: Term, pattern: RegExp) => () => ringed(term)().some(text => pattern.test(text));

const until = (check: () => boolean) =>
  vi.waitFor(
    () => {
      if (!check()) {
        throw new Error('not yet');
      }
    },
    { timeout: 15_000 },
  );

// The text the ring holds, once it sits on one element.
const ringLabel = (term: Term) => {
  const labels = ringed(term)()
    .map(text => text.trim())
    .filter(Boolean);
  return labels.length === 1 ? labels[0] : undefined;
};

// Presses the key until the check holds, each press waiting for the ring to move; a key sent as the ring lands can be
// dropped, and the ring that stays put is pressed again. A move is the ring's text changing: a redraw that only shifts
// blank reversed cells left the ring where it was, and a press sent on it overshot the robot onto ⚙ (#3718, #3720).
const walk = async (term: Term, key: () => string, check: () => boolean) => {
  for (let step = 0; step < 6 && !check(); step += 1) {
    const before = ringLabel(term);
    term.write(key());
    await vi
      .waitFor(
        () => {
          const now = ringLabel(term);
          if (now === undefined || now === before) {
            throw new Error('the ring has not moved');
          }
        },
        { timeout: 5000 },
      )
      .catch(() => undefined);
  }
  await until(check);
};

/** The status row and the issue list come from the state part of `tf pane --json` (#2111). */
test.skip("The pane draws main and the issues from tf's /pane read", async ({ terminal }) => {
  const term = await start(terminal);
  await expectTerminal(term.getByText('tests due')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('#7 One read')).toBeVisible({ timeout: 15_000 });
}, 60_000);

/** The robot popover lists the scheduled agents from the same read, not from `tf agents --json` (#2111). */
test.skip("The robot popover lists the scheduled agents from tf's /pane read", async ({ terminal }) => {
  const term = await start(terminal);
  await expectTerminal(term.getByText('#7 One read')).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await until(() => ringed(term)().some(text => text.trim()));
  await walk(term, () => '\x1b[A', ringHolds(term, /tests due|^🤖\s*$|^⚙/));
  await walk(term, () => (ringHolds(term, /^⚙/)() ? '\x1b[D' : '\x1b[C'), ringHolds(term, /^🤖\s*$/));
  term.write('\r');
  await expectTerminal(term.getByText('Esc close')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/nightly +2026-12-10 03:00 UTC/)).toBeVisible({ timeout: 15_000 });
}, 60_000);
