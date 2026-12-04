import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';
import { repo } from '../twilight-factory/review/review-repos.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its element in reverse video. Read by cell, since an emoji on a row is two cells wide.
const ringed = (term: ReturnType<typeof startClaude>) => () =>
  Array.from({ length: 40 }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: 160 }, (__, col) => term._getCharAt(row, col)).filter(cell => cell.reverse).map(cell => cell.data).join(''),
  );

test('Tab walks the review diff file by file, scrolling each file into view', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: repo().dir });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/review [▱▰]+ \d+\/\d+/)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/#91 /));
  term.write('\x1b[A');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/tests running \(plain\)$/));
  term.write('\x1b[C');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/^review /));
  term.write('\r');
  await expectTerminal(term.getByText('diff --git a/reviews/')).toBeVisible({ timeout: 15_000 });
  // The ring starts on back; the arrows scroll by a line, and each Tab stops on the next file's header.
  term.write('\t');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/^diff --git a\/reviews\//));
  term.write('\t');
  await expect.poll(ringed(term)).toContain('diff --git a/src/add.ts b/src/add.ts');
  term.write('\t');
  await expect.poll(ringed(term)).toContain('diff --git a/tests/specs/new.test.ts b/tests/specs/new.test.ts');
  term.write('\t');
  await expect.poll(ringed(term)).toContain('diff --git a/tests/specs/old.test.ts b/tests/specs/old.test.ts');
});
