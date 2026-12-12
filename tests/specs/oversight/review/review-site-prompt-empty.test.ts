/**
 * The review site copies Claude Code, whose prompt box shows no placeholder text, so the site's box starts empty too
 * (#2173).
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);
const html = readFileSync(new URL('index.html', site), 'utf8');

/** Kevin asked to remove the "Ask about this card" hint, so the prompt textarea carries no placeholder. */
test.skip('The review page prompt box has no placeholder text', () => {
  const textarea = html.match(/<textarea[^>]*>/)?.[0];
  expect(textarea).toBeDefined();
  expect(textarea).not.toContain('placeholder');
});
