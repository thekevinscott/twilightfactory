/**
 * A review card's header is one compact line in smaller type, links kept (#1939). It leaves room on the card for the
 * comment itself. The buttons moved below the comment when the card was laid out top-down (#2586).
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);

type Card = (review: Record<string, unknown>) => string;
const loadCard = async () => ((await import(new URL('card.js', site).href).catch(() => ({}))) as { card?: Card }).card;

const REPO = 'thekevinscott/twilightfactory';
const SHA = `d63c335${'0'.repeat(33)}`;

const flag = {
  hash: 'abcd1234',
  target: 'pr',
  commit: SHA,
  file: null,
  line: null,
  level: 0,
  html: '<p>Changes a machine.</p>',
  source: 'issue #1666',
  created: '2026-12-08T14:08:00.000Z',
  images: [],
  reviewed: false,
  reviewedBy: null,
  reviewedOn: null,
  pending: false,
  repo: REPO,
  pr: { number: 1676, title: "tf pushes a fixer's commits as they land" },
  subject: null,
};

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

/** The header's parts sit on a single line in order, smaller than the comment; the buttons follow the comment (#2586). */
test('A review card header is one line: level, source, filed, commit and pull request, in smaller type', async () => {
  const card = await loadCard();
  expect(card).toBeTypeOf('function');
  if (card === undefined) {
    return;
  }

  const html = card(flag);
  const header = /<header>(?<inner>[\s\S]*?)<\/header>/.exec(html)?.groups?.inner ?? '';
  expect(header).not.toMatch(/<dt>|<dl>/);
  expect(text(header)).toBe("L0 · issue #1666 · 2026-12-08 14:08 · d63c335 · #1676 tf pushes a fixer's commits as they land");
  expect(html.indexOf('Mark reviewed')).toBeGreaterThan(html.indexOf('Changes a machine.'));
  expect(header).toContain(`href="https://github.com/${REPO}/issues/1666"`);
  expect(header).toContain(`href="https://github.com/${REPO}/commit/${SHA}"`);
  expect(header).toContain(`href="https://github.com/${REPO}/pull/1676"`);

  const css = readFileSync(new URL('style.css', site), 'utf8');
  const rule = /\.card header\s*\{(?<body>[^}]*)\}/.exec(css)?.groups?.body ?? '';
  expect(rule).toMatch(/flex-wrap:\s*nowrap/);
  expect(rule).toMatch(/font-size:\s*0?\.[0-8]\d*rem/);
});
