/**
 * The URL the pane shows, as the mod's own review server serves it, opened in a real browser (#1627).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { chromium } from 'playwright-core';
import { expect, onTestFinished } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';
import { repo } from './review/review-repos.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const ringed = (term: ReturnType<typeof startClaude>) => () =>
  Array.from({ length: 40 }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: 160 }, (__, col) => term._getCharAt(row, col))
      .filter(cell => cell.reverse)
      .map(cell => cell.data)
      .join(''),
  );

const URL_SHOWN = /http:\/\/localhost:\d+\//;

const shownUrl = (term: ReturnType<typeof startClaude>) =>
  term
    .getBuffer()
    .map(row => row.join(''))
    .map(line => URL_SHOWN.exec(line)?.[0])
    .find(Boolean);

const FLAG = 'target = "pr"\nlevel = 2\ncomment = "Opened from the pane."\nsource = "issue #1627"\n';

/** A flag in .tf/review shows up as one card on the page, so the served site reads the repository it runs in. */
test.skip('The review URL the pane shows opens the review page with its card', async ({ terminal }) => {
  const { dir } = repo({ '.tf/review/abcd/comment.toml': FLAG, '.twilightfactory.toml': '[review.server]\nport = 0\n' });
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: dir });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/review +release/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/tests running/)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/#91 /));
  term.write('\x1b[A');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/tests running \(plain\)$/));
  term.write('\x1b[C');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/^review$/));
  term.write('\r');
  await expect.poll(() => shownUrl(term), { timeout: 15_000 }).toBeDefined();

  const browser = await chromium.launch();
  onTestFinished(() => browser.close());
  const page = await browser.newPage();
  const response = await page.goto(shownUrl(term) as string);
  expect(response?.status()).toBe(200);
  await page.locator('article.card', { hasText: 'Opened from the pane.' }).waitFor({ timeout: 15_000 });
  expect(await page.locator('article.card').count()).toBe(1);
}, 60_000);
