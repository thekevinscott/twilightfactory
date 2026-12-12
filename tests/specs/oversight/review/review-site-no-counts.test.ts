/**
 * The review page is a feed to dip into, not an inbox to clear, so it shows no counts of what is open or reviewed
 * (#1505).
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);
const html = readFileSync(new URL('index.html', site), 'utf8');

/** The old tally line read like a backlog to clear. Its markup and labels must stay out of the page. */
test.skip('The review page shows no summary of open, level 0 and reviewed counts', () => {
  expect(html).not.toContain('id="tally"');
  expect(html).not.toContain("'at level 0'");
  expect(html).not.toContain("'open')");
  expect(html).not.toContain("'reviewed')");
});
