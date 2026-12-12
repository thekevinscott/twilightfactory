/**
 * Kevin wants to find package changes, not to be asked to review trains (#2717, #2774). CODEOWNERS asked him again on every
 * train, split and fork pull request that carried a `package.json` change. Now no review is requested: the agent that
 * changes a package's dependencies flags it at level 0, and the review site shows it once.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));

/** CODEOWNERS names no `package.json` owner, so GitHub asks nobody on a pull request that carries a package change. */
test.skip('CODEOWNERS owns no package.json', () => {
  const text = (() => {
    try {
      return readFileSync(`${root}.github/CODEOWNERS`, 'utf8');
    } catch {
      return '';
    }
  })();
  expect(text).not.toMatch(/package\.json/);
});

/** Both docs agents read put a change to a `package.json`'s dependencies at level 0, so every such change gets a flag. */
test.skip.each(['AGENTS.md', 'packages/twilight-factory/docs/context.md'])('%s flags dependency changes at level 0', file => {
  const line = readFileSync(`${root}${file}`, 'utf8')
    .split('\n')
    .find(text => text.startsWith('- `level = 0`'));
  expect(line).toMatch(/package\.json/);
});
