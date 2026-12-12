/** The review site's cards look like factory tickets, lit by level, with reviewed ones faded back (#1473). */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, site), 'utf8');

type Card = (review: Record<string, unknown>) => string;
const loadCard = async () => ((await import(new URL('card.js', site).href).catch(() => ({}))) as { card?: Card }).card;

const COMMIT = '8841ed66aa11';

const flag = (level: number, extra: Record<string, unknown> = {}) => ({
  hash: `level${level}`,
  target: 'file',
  commit: COMMIT,
  file: 'packages/twilight-factory/src/tests-due.ts',
  line: 14,
  level,
  html: '<p>Changes a <strong>machine</strong>.</p>',
  source: 'issue #1473',
  created: '2026-12-07T11:30:00.000Z',
  images: [],
  reviewed: false,
  reviewedBy: null,
  reviewedOn: null,
  pending: false,
  ...extra,
});

// The body of every rule whose selector names `selector`.
const rules = (css: string, selector: string) =>
  [...css.matchAll(/(?<names>[^{}]+)\{(?<body>[^}]*)\}/g)]
    .filter(({ groups }) => groups?.names?.split(',').some(name => name.trim().endsWith(selector)))
    .map(({ groups }) => groups?.body?.trim())
    .join(';');

/**
 * Level 0 flags need to stand out in a long feed, so each level gets its own class and style. A reviewed card fades
 * through opacity rather than disappearing.
 */
test.skip('A level 0 card carries a marker distinct from a level 4 card, and a reviewed card is drawn dimmed', async () => {
  const card = await loadCard();
  expect(card).toBeTypeOf('function');
  if (card === undefined) {
    return;
  }

  const urgent = card(flag(0));
  const minor = card(flag(4));
  const seen = card(flag(4, { reviewed: true, reviewedBy: 'Kevin', reviewedOn: '2026-12-08' }));

  expect(urgent).toMatch(/<article class="card level-0"/);
  expect(minor).toMatch(/<article class="card level-4"/);
  expect(seen).toMatch(/<article class="card level-4 reviewed"/);
  expect(urgent).toContain('<code>packages/twilight-factory/src/tests-due.ts:14</code>');
  expect(urgent).toContain(`<code>${COMMIT.slice(0, 7)}</code>`);
  expect(urgent).toContain(flag(0).html);

  const html = read('index.html');
  expect(html).toContain('href="./style.css"');
  expect(html).toContain('src="./review-page.js"');
  expect(read('review-page.js')).toMatch(/import \{ card \} from '\.\/card\.js'/);

  const css = read('style.css');
  expect(rules(css, '.level-0')).not.toBe('');
  expect(rules(css, '.level-4')).not.toBe('');
  expect(rules(css, '.level-0')).not.toBe(rules(css, '.level-4'));
  expect(rules(css, '.reviewed')).toMatch(/opacity:\s*0?\.\d+/);
});
