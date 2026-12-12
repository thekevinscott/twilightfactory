/**
 * The review site's pages open with only their tab row: no "twilight factory" title and no skyline under it, so the
 * page's content gets that height back (#2178).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, site), 'utf8');

/**
 * Kevin asked for the header gone except for the tabs, on every page of the site. Files and system are tabs of
 * index.html since #2182, so it is the one page left.
 */
describe.skip("The review site's header", () => {
  /** The pane's top row is the tab row and nothing else: no title, no skyline drawing. */
  test('index.html shows only the tabs at the top', () => {
    const html = read('index.html');
    expect(html).not.toMatch(/<h1/);
    expect(html).not.toMatch(/skyline/);
    const top = html.match(/<section class="pane"[^>]*>\s*(?<first><[^>]+>)/)?.groups?.first ?? '';
    expect(top).toMatch(/^<nav class="pages"/);
  });

  /** The styles drop the title and the skyline, and the room the skyline sat in under the tabs. */
  test('The stylesheet keeps no room for the title or the skyline', () => {
    const css = read('page.css');
    expect(css).not.toMatch(/\.skyline/);
    expect(css).not.toMatch(/\.masthead h1/);
    expect(css).not.toMatch(/4\.5rem/);
  });
});
