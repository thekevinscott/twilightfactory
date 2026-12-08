import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

// #1505: the review page is a feed you dip into, not an inbox to clear, so it shows no counts of what is open or reviewed.

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);
const html = readFileSync(new URL('index.html', site), 'utf8');

test('The review page shows no summary of open, level 0 and reviewed counts', () => {
  expect(html).not.toContain('id="tally"');
  expect(html).not.toContain("'at level 0'");
  expect(html).not.toContain("'open')");
  expect(html).not.toContain("'reviewed')");
});
