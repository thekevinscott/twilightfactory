/**
 * A flag's comment is written for Kevin, who knows the design but not the code (#1945). Agents read the rule from
 * AGENTS.md or tf's context doc, so both must spell it out.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * Each doc says what a flag's comment must explain: what tf does differently, why, why it is flagged and what to check.
 */
test.skip.each(['AGENTS.md', 'packages/twilight-factory/docs/context.md'])('%s says what a flag comment must explain', file => {
  const text = readFileSync(`${root}${file}`, 'utf8');
  expect(text).toContain('no state or input names');
  expect(text).toContain('what tf now does differently, as he would see it');
  expect(text).toContain('why the change was made');
  expect(text).toContain('why it is flagged');
  expect(text).toContain('nothing, for the record');
});
