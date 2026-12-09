import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// #1945: a flag's comment is written for Kevin, who knows the design, not the code.

const root = fileURLToPath(new URL('../../../', import.meta.url));

test.each(['AGENTS.md', 'packages/twilight-factory/docs/context.md'])('%s says what a flag comment must explain', file => {
  const text = readFileSync(`${root}${file}`, 'utf8');
  expect(text).toContain('no state or input names');
  expect(text).toContain('what tf now does differently, as he would see it');
  expect(text).toContain('why the change was made');
  expect(text).toContain('why it is flagged');
  expect(text).toContain('nothing, for the record');
});
