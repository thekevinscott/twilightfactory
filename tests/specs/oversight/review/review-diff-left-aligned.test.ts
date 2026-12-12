/**
 * A card's diff reads like code: its lines start at the card's left edge, and a long line scrolls inside the diff
 * instead of stretching the card past the page's column (#1927).
 */
import { readFileSync } from 'node:fs';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, test } from 'vitest';

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, site), 'utf8');

type Card = (review: Record<string, unknown>, files?: unknown[], merge?: null, mergedPr?: null, options?: { full?: boolean; showHidden?: boolean }) => string;

const TOML = [
  'target = "pr"',
  'commit = "d63c3351"',
  'level = 0',
  `comment = "${'A long flag comment that runs well past the width of the page. '.repeat(6)}"`,
  'source = "issue #1666"',
  'created = 2026-12-08T14:08:45Z',
];

const FILE = {
  path: '.tf/review/03650666/comment.toml',
  lines: TOML,
  hunks: [{ oldStart: 0, newStart: 1, lines: TOML.map((text, i) => ({ kind: 'add', old: null, new: i + 1, text })) }],
};

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

/** In a real browser, the diff's lines line up with the card's left edge and no card is wider than the column. */
test.skip("A flag file's diff on a card is left aligned and stays inside the page's column", async () => {
  const { card } = (await import(new URL('card.js', site).href)) as { card: Card };
  const html = card(
    {
      hash: '03650666',
      target: 'pr',
      commit: 'd63c3351',
      level: 0,
      html: '<p>Changes a machine.</p>',
      source: 'issue #1666',
      created: '2026-12-08T14:08:45Z',
      images: [],
      reviewed: false,
    },
    [FILE],
    null,
    null,
    { full: true, showHidden: true },
  );
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.setContent(
      `<!doctype html><html><head><style>${read('style.css')}${read('chat.css')}</style></head><body><nav class="deck"><button>next</button></nav><main id="reviews">${html}</main></body></html>`,
    );
    const box = await page.evaluate(() => {
      const rect = (selector: string) => {
        const found = document.querySelector(selector)?.getBoundingClientRect();
        return { left: found?.left ?? Number.NaN, right: found?.right ?? Number.NaN };
      };
      const code = document.querySelector('.diff td.code');
      return {
        main: rect('main'),
        card: rect('article.card'),
        diff: rect('.diff'),
        align: code ? getComputedStyle(code).textAlign : null,
      };
    });
    expect(box.card.right).toBeLessThanOrEqual(box.main.right);
    expect(box.diff.right).toBeLessThanOrEqual(box.card.right);
    expect(box.diff.left).toBeGreaterThanOrEqual(box.card.left);
    expect(['start', 'left']).toContain(box.align);
  } finally {
    await page.close();
  }
}, 30_000);
