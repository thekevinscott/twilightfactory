/**
 * A review card's diff is laid out like GitHub's (#1936): narrow gutters, code flush left, long lines scrolling inside
 * the file, and one compact expander row between hunks. Wide gutters and centred code made diffs hard to read.
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);

type Card = (review: Record<string, unknown>, files?: unknown[], merge?: null, mergedPr?: null, options?: { full?: boolean }) => string;
const loadCard = async () => ((await import(new URL('card.js', site).href).catch(() => ({}))) as { card?: Card }).card;

const ctx = (n: number) => ({ kind: 'ctx', old: n, new: n, text: `line ${n}` });
const lines = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`);
const FILE = {
  path: 'src/a.ts',
  lines,
  hunks: [
    { oldStart: 10, newStart: 10, lines: [ctx(10), ctx(11), ctx(12)] },
    { oldStart: 40, newStart: 40, lines: [ctx(40), ctx(41), ctx(42)] },
  ],
};

const review = {
  hash: 'aaaa',
  target: 'commit',
  commit: 'abcdef12',
  level: 3,
  html: `<p>${'A long comment that must not widen the gutters. '.repeat(20)}</p>`,
  source: 'issue #1936',
  created: null,
  images: [],
  reviewed: false,
  reviewedBy: null,
  reviewedOn: null,
  pending: false,
};

// The body of every rule whose selector ends with `selector`.
const rules = (css: string, selector: string) =>
  [...css.matchAll(/(?<names>[^{}]+)\{(?<body>[^}]*)\}/g)]
    .filter(({ groups }) => groups?.names?.split(',').some(name => name.trim().endsWith(selector)))
    .map(({ groups }) => groups?.body?.trim())
    .join(';');

/** Two hunks with a gap between them get a single expander row, with the down and up controls side by side (#1936). */
test.skip('A diff shows one expander row between hunks, holding both of its controls', async () => {
  const card = await loadCard();
  expect(card).toBeTypeOf('function');
  if (card === undefined) {
    return;
  }
  // A commit flag's card keeps its diff collapsed until expanded (#1950).
  const drawn = card(review, [FILE], null, null, { full: true });
  const between = drawn.slice(drawn.indexOf('line 12'), drawn.indexOf('line 40'));
  expect(between.match(/<tr class="expand"/g) ?? []).toHaveLength(1);
  expect(between).toMatch(/data-expand="down"[^>]*data-hunk="0"/);
  expect(between).toMatch(/data-expand="up"[^>]*data-hunk="1"/);
});

/**
 * The stylesheet sizes line-number gutters to their digits, aligns code to the start, and scrolls long lines inside the
 * file rather than widening the page (#1936).
 */
test.skip("A diff's gutters fit their digits, its code sits flush left, and long lines scroll inside the file", () => {
  const css = readFileSync(new URL('style.css', site), 'utf8');
  const num = rules(css, '.diff .num');
  expect(num).not.toMatch(/inline-size:\s*\d+%/);
  expect(num).toMatch(/white-space:\s*nowrap/);
  expect(num).toMatch(/text-align:\s*start/);
  expect(rules(css, '.diff table')).toMatch(/min-inline-size:\s*100%/);
  expect(rules(css, '.diff table')).not.toMatch(/(?<!min-)inline-size:\s*100%/);
  expect(rules(css, '.diff .code')).toMatch(/text-align:\s*start/);
  expect(rules(css, '.diff')).toMatch(/overflow-x:\s*auto/);
  expect(rules(css, '.inline-comment .body')).toMatch(/contain:\s*inline-size/);
  expect(rules(css, 'main')).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  expect(css).not.toMatch(/\.diff[^{]*\{[^}]*text-align:\s*center/);
});
