/**
 * The review action in the tf pane starts a local review server and shows its URL (#1208).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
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

/** The pane shows a link, not the diff or the mark-reviewed controls, and the link serves the review site. */
test.skip('Opening the review shows only the URL of a local Vite server, which serves the review site (#1208, #1400, #1446)', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: repo().dir });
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
  expect(term.getByText('diff --git').cells).toHaveLength(0);
  expect(term.getByText('mark reviewed').cells).toHaveLength(0);

  const page = await fetch(shownUrl(term) as string);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain('<title>tf review</title>');
});
