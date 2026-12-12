/**
 * The rest of the pane is drawn from tf's API too: stale age and read-only come as named warnings, an issue row's
 * glyph follows its named status, and the robot popover lists the agents `tf pane --json` gives (#2111). Nothing on the
 * pane is the mod's own (#1281).
 */
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { expect, test, vi } from 'vitest';
import { claudeSession, claudeVersion, startClaude } from '../../claude-code.ts';

const COLS = 200;

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const STALE_MS = 10 * 60_000;

const response = {
  repo: 'thekevinscott/twilightfactory',
  main: { state: 'GO', label: 'tests due', tone: 'blue' },
  warnings: [
    { kind: 'stale', ms: STALE_MS, text: 'stale: 10m old' },
    { kind: 'behind', commits: 2, text: 'main is 2 commits behind origin/main' },
  ],
  // The status says tests failed; the old icon says merging, so a row drawn from the icon shows 🚀.
  issues: [{ number: 7, title: 'Legible pane', state: 'open', status: 'TESTS_FAILED', icon: '🚀', pullRequests: [] }],
};

const READ_ONLY = { kind: 'read-only', text: 'read-only: another session is active' };

const agents = [{ name: 'qa', cron: '0 3 * * *', next: '2026-12-08T03:00:00.000Z' }];

// `tf pane --json` prints the response, built ten minutes ago, and the scheduled agents, with the read-only warning when
// the mod names its session; `tf active` says another session writes, so a mod that works read-only out itself shows it unasked.
const tfAnswering = () => {
  const pkg = mkdtempSync(path.join(tmpdir(), 'tf-legible-pane-'));
  cpSync(mod, path.join(pkg, 'mod'), { recursive: true });
  mkdirSync(path.join(pkg, 'dist'));
  const pane = `const body = ${JSON.stringify(response)};
const named = process.argv.includes('--session');
const state = { ...body, warnings: [...(named ? [${JSON.stringify(READ_ONLY)}] : []), ...body.warnings], builtAt: new Date(Date.now() - ${STALE_MS}).toISOString() };
process.stdout.write(JSON.stringify({ state, settings: {}, agents: ${JSON.stringify(agents)} }));`;
  const cli = [
    'const [command] = process.argv.slice(2);',
    `if (command === 'pane') { ${pane} }`,
    `else if (command === 'active') { process.stdout.write(JSON.stringify({ session: '1' })); }`,
    'else { process.exit(1); }',
  ].join('\n');
  writeFileSync(path.join(pkg, 'dist/cli.js'), `${cli}\n`);
  return path.join(pkg, 'mod');
};

type Term = ReturnType<typeof startClaude>;

const session = claudeSession(async terminal => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod: tfAnswering(), env, cols: COLS, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('#7 Legible pane')).toBeVisible({ timeout: 15_000 });
  return term;
});

// The whole text of the row a match sits on.
const rowOf = (term: Term, text: string | RegExp) => {
  const [cell] = term.getByText(text).cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell.
  return Array.from({ length: COLS }, (_, col) => term._getCharAt(cell?.row ?? 0, col).data).join('');
};

const statusText = (term: Term) => {
  const row = rowOf(term, 'tests due');
  return row
    .slice(row.indexOf('◯') + 1)
    .replace(/\s+review\b.*$/, '')
    .trim();
};

/**
 * The mod adds no warnings of its own, such as a stale age it works out itself, so an agent reading the API sees what
 * Kevin sees (#1281).
 */
test.skip("The status row's stale age and read-only come from the API's warnings, and nothing else", async () => {
  const term = session();
  const warnings = [READ_ONLY, ...response.warnings];
  const expected = [response.main.label, ...warnings.map(({ text }) => `⚠ ${text}`)].join(' · ');
  await expect.poll(() => statusText(term), { timeout: 15_000 }).toBe(expected);
}, 60_000);

/**
 * The fixture's status says tests failed while its old icon says merging, so a row drawn from the icon would show the
 * wrong state (#1281).
 */
test.skip("An issue row's glyph follows the API's named status, not its icon", async () => {
  const term = session();
  const row = rowOf(term, '#7 Legible pane');
  expect(row).toContain('❌');
  expect(row).not.toContain('🚀');
}, 60_000);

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
// blank reversed cells left the ring where it was, and a press sent on it overshot the robot onto ⚙ (#3718).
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

/**
 * Scheduled agents and their next fire times come from tf's API, not from the mod reading their crons itself (#1281).
 */
test.skip("The robot popover lists each agent's name and next fire as `tf pane --json` gives them", async () => {
  const term = session();
  // ctrl+x tab rings a cell, the issue's or one on the status row; walk from it to the robot button.
  term.write('\x18');
  term.write('\t');
  await until(() => ringed(term)().some(text => text.trim()));
  await walk(term, () => '\x1b[A', ringHolds(term, /tests due|^🤖\s*$|^⚙/));
  await walk(term, () => (ringHolds(term, /^⚙/)() ? '\x1b[D' : '\x1b[C'), ringHolds(term, /^🤖\s*$/));
  await until(ringHolds(term, /^🤖\s*$/));
  term.write('\r');
  await expectTerminal(term.getByText('Esc close')).toBeVisible({ timeout: 15_000 });
  for (const { name, next } of agents) {
    const fire = `${next.slice(0, 10)} ${next.slice(11, 16)} UTC`;
    await expectTerminal(term.getByText(new RegExp(`${name} +${fire}`))).toBeVisible({ timeout: 15_000 });
  }
  // Esc closes the popover onto the robot button, and Esc again hands the keys back to the prompt.
  term.write('\x1b');
  await expectTerminal(term.getByText('Esc close')).notToBeVisible({ timeout: 15_000 });
  await until(ringHolds(term, /^🤖\s*$/));
  term.write('\x1b');
  await until(() => !ringHolds(term, /^🤖\s*$/)());
}, 60_000);
