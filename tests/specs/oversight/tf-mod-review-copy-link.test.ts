/**
 * The mod's review view sits in a narrow column, so the review site's keyed link wraps over several lines, and a click
 * opens only its first: the plain address, which carries no key, so the page's chat can't send (#2736). The view's
 * copy link button copies the whole link instead.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const COLS = 160;
const WAIT_MS = 20_000;

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its element in reverse video.
const ringed = (term: ReturnType<typeof startClaude>) => () =>
  Array.from({ length: 40 }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: COLS }, (__, col) => term._getCharAt(row, col))
      .filter(cell => cell.reverse)
      .map(cell => cell.data)
      .join(''),
  );

const reviewRepo = () => {
  const cwd = gitRepo();
  mkdirSync(path.join(cwd, '.tf'), { recursive: true });
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${45_000 + Math.floor(Math.random() * 5000)}\n`);
  return cwd;
};

/**
 * Kevin opens the review view from the status row, once it shows the site's link, moves to copy link and presses it.
 * tf tells him the link is copied.
 */
test('The review view copies the review site’s link', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, {
    mod,
    env: { ...proxyEnv('claude-code/issue-row-robot-long', log), GH_TOKEN: 'gho_mod' },
    cols: COLS,
    cwd: reviewRepo(),
  });
  await expectTerminal(term.getByText(/review +release/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/#91 /));
  term.write('\x1b[A');
  term.write('\x1b[C');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/^review$/));
  term.write('\r');
  await expectTerminal(term.getByText(/http:\/\//)).toBeVisible({ timeout: WAIT_MS });
  term.write('\x1b[C');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/^copy link$/));
  term.write('\r');
  await expectTerminal(term.getByText("tf: copied the review site's link")).toBeVisible({ timeout: WAIT_MS });
}, 60_000);
