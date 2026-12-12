/**
 * A card's diff hides hidden files, any path with a segment that starts with `.`, such as a flag's
 * `comment.toml` under `.tf/review/` (#1932). A toggle inside the card's collapsed evidence, named for the paths it
 * shows, such as `.tf/` and `.github/`, brings them back (#2586).
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);

type Card = (
  review: Record<string, unknown>,
  files?: unknown[],
  merge?: string | null,
  pr?: unknown,
  options?: { full?: boolean; showHidden?: boolean },
) => string;
const loadCard = async () => ((await import(new URL('card.js', site).href).catch(() => ({}))) as { card?: Card }).card;

const file = (path: string) => ({
  path,
  hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: 'add', old: null, new: 1, text: `in ${path}` }] }],
  lines: [`in ${path}`, 'more', 'more'],
});

const review = { hash: 'abc', level: 2, target: 'commit', commit: 'deadbeef', html: '<p>x</p>', images: [], reviewed: false, pending: false };
const files = [file('.tf/review/03650666/comment.toml'), file('src/a.ts'), file('src/.hidden/b.ts')];

/** Hidden paths drop out of a card's diff until the toggle is on, then come back. */
test.skip('A card hides hidden files in its diff unless asked to show them', async () => {
  const card = await loadCard();
  expect(card).toBeTypeOf('function');
  if (card === undefined) {
    return;
  }

  const hidden = card(review, files, null, null, { full: true });
  expect(hidden).toContain('src/a.ts');
  expect(hidden).not.toContain('.tf/review/03650666/comment.toml');
  expect(hidden).not.toContain('src/.hidden/b.ts');
  expect(hidden).toContain('data-file="1"');
  expect(hidden).not.toContain('data-file="0"');

  const shown = card(review, files, null, null, { full: true, showHidden: true });
  expect(shown).toContain('.tf/review/03650666/comment.toml');
  expect(shown).toContain('src/.hidden/b.ts');
});

/** The toggle sits with the diff it changes, inside the card's evidence, not at the top of the page (#2586). */
test.skip("The hidden files toggle sits inside a card's evidence and names the paths it shows", async () => {
  const card = await loadCard();
  expect(card).toBeTypeOf('function');
  if (card === undefined) {
    return;
  }

  const shown = card(review, files);
  const evidence = shown.search(/<details[^>]*>\s*<summary>[^<]*evidence/i);
  const toggle = shown.search(/<input[^>]*type="checkbox"[^>]*data-show-hidden/);
  expect(evidence).toBeGreaterThan(-1);
  expect(toggle).toBeGreaterThan(evidence);
  expect(shown).toMatch(/data-show-hidden[^>]*\/>[^<]*\.tf\/[^<]*\.github\//);

  const page = readFileSync(new URL('index.html', site), 'utf8');
  expect(page).not.toMatch(/data-show-hidden/);
});
