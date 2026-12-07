import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// #398: one marker with a number from 0 (most important) to 4, the same in PR bodies, commits and code, found with one plain search.

const root = fileURLToPath(new URL('../../../', import.meta.url));

test.each(['AGENTS.md', 'packages/twilight-factory/docs/context.md'])('%s documents the <FLAG:level> marker', file => {
  const text = readFileSync(`${root}${file}`, 'utf8');
  for (const level of [0, 1, 2, 3, 4]) {
    expect(text).toContain(`<FLAG:${level}>`);
  }
  expect(text).not.toContain('<FLAG:high>');
  expect(text).toContain('<FLAG:[01]>');
  expect(text).toContain('git log --grep');
  expect(text).toContain('grep -rn');
});
