/** Arrow keys on the pane when there are no open issues (#1081). */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { clockTicks, startClaude } from '../../claude-code.ts';

const COLS = 160;

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its element in reverse video: each row's reversed text, blank rows dropped.
const ringed = (term: ReturnType<typeof startClaude>) => () =>
  Array.from({ length: 40 }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: COLS }, (__, col) => term._getCharAt(row, col))
      .filter(cell => cell.reverse)
      .map(cell => cell.data)
      .join(''),
  ).filter(text => text.trim() !== '');

const start = async (terminal: Parameters<typeof startClaude>[0]) => {
  const { log } = await proxyRequests();
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const env = { ...proxyEnv('claude-code/empty-list', log), GH_TOKEN: 'gho_mod', TF_SYSTEMD_LOG: systemd, TF_REFRESH_MS: '300' };
  const term = startClaude(terminal, { mod, env, cols: COLS, cwd: gitRepo() });
  await expectTerminal(term.getByText(/tests running \(plain\).*release/)).toBeVisible({ timeout: 15_000 });
  return { term, systemd };
};

/** With no open issues, Up from the prompt did nothing, so the pane could not be reached by keys (#1081). */
test.skip('With an empty list, Up from the prompt rings the status', async ({ terminal }) => {
  const { term } = await start(terminal);
  term.write('\x1b[A');
  await expect.poll(ringed(term)).toEqual([expect.stringMatching(/tests running \(plain\)$/)]);
}, 60_000);

/** With no list below, Down on the status walked the row left to right, which made Down act like Right (#1081). */
test.skip('With an empty list, Down on the status leaves the ring there', async ({ terminal }) => {
  const { term, systemd } = await start(terminal);
  // With no row to ring, Tab gives the pane the keys and the first Down rings the status.
  term.write('\x18');
  term.write('\t');
  term.write('\x1b[B');
  await expect.poll(ringed(term)).toEqual([expect.stringMatching(/tests running \(plain\)$/)]);
  term.write('\x1b[B');
  // The ring staying put draws nothing new to wait on, so wait for three more ticks of the mod's clock past the key.
  const ticked = clockTicks(systemd);
  await expect.poll(() => clockTicks(systemd), { timeout: 15_000 }).toBeGreaterThan(ticked + 2);
  expect(ringed(term)()).toEqual([expect.stringMatching(/tests running \(plain\)$/)]);
}, 60_000);
