/**
 * The review site's pages open with only their tab row: no "twilight factory" title and no skyline under it, so the
 * page's content gets that height back (#2178).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, site), 'utf8');

const PAGES = ['index.html', 'files.html', 'system.html', 'issue.html'];

/** Kevin asked for the header gone except for the tabs, on every page of the site. */
describe("The review site's header", () => {
  /** The header holds the tab row and nothing else: no title, no skyline drawing. */
  test.each(PAGES)('%s shows only the tabs at the top', name => {
    const html = read(name);
    expect(html).not.toMatch(/<h1/);
    expect(html).not.toMatch(/skyline/);
    const header = html.match(/<header class="masthead">(?<inner>[\s\S]*?)<\/header>/)?.groups?.inner.trim() ?? '';
    expect(header).toMatch(/^<nav class="pages">[\s\S]*<\/nav>$/);
  });

  /** The styles drop the title and the skyline, and the room the skyline sat in under the tabs. */
  test('The stylesheet keeps no room for the title or the skyline', () => {
    const css = read('page.css');
    expect(css).not.toMatch(/\.skyline/);
    expect(css).not.toMatch(/\.masthead h1/);
    expect(css).not.toMatch(/4\.5rem/);
  });
});
