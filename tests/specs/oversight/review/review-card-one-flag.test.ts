/**
 * #1950, Kevin: "By default, we should only show a single comment at a time. Not multiple comments and not the full
 * diff. Just show me the chunk and the comment, and give me the option to expand it." A review card shows one flag
 * with only the hunk it points at, and a control expands it to the full diff.
 */
import { expect, test } from 'vitest';

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);

interface Line {
  kind: 'add' | 'del' | 'ctx';
  old: number | null;
  new: number | null;
  text: string;
}
interface Hunk {
  oldStart: number;
  newStart: number;
  lines: Line[];
}
interface DiffFile {
  path: string;
  hunks: Hunk[];
  lines: string[];
}

type Card = (
  review: Record<string, unknown>,
  files?: DiffFile[],
  merge?: string | null,
  mergedPr?: unknown,
  options?: { full?: boolean; showHidden?: boolean },
) => string;
const loadCard = async () => ((await import(new URL('card.js', site).href).catch(() => ({}))) as { card?: Card }).card;

const lines = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`);
const hunk = (at: number, text: string): Hunk => ({
  oldStart: at,
  newStart: at,
  lines: [
    { kind: 'ctx', old: at, new: at, text: lines[at - 1] ?? '' },
    { kind: 'add', old: null, new: at + 1, text },
    { kind: 'ctx', old: at + 1, new: at + 2, text: lines[at] ?? '' },
  ],
});

const FLAGGED: DiffFile = { path: 'src/a.ts', hunks: [hunk(5, 'flagged change'), hunk(40, 'far change')], lines };
const OTHER: DiffFile = { path: 'src/other.ts', hunks: [hunk(10, 'other change')], lines };

const flag = (extra: Record<string, unknown>) => ({
  hash: 'ffff',
  target: 'file',
  commit: 'abcdef12',
  file: 'src/a.ts',
  line: 6,
  level: 3,
  html: '<p>A shortcut.</p>',
  source: 'issue #1950',
  created: null,
  images: [],
  reviewed: false,
  reviewedBy: null,
  reviewedOn: null,
  pending: false,
  ...extra,
});

/**
 * A flag on a file line shows its comment and the one hunk around that line, not the file's other hunks or other
 * files, until the full-diff control is used (#1950).
 */
test.skip('A file flag card shows its comment and only the hunk it points at, with a control to expand to the full diff', async () => {
  const card = await loadCard();
  expect(card).toBeTypeOf('function');
  if (card === undefined) {
    return;
  }
  const review = flag({});

  const shown = card(review, [OTHER, FLAGGED]);
  expect(shown).toContain('flagged change');
  expect(shown).toContain(review.html);
  expect(shown).not.toContain('far change');
  expect(shown).not.toContain('other change');
  expect(shown).not.toContain('src/other.ts');
  expect(shown).toMatch(/<button[^>]*data-full/);
  expect(shown).toMatch(/<button[^>]*data-expand="up"[^>]*data-file="1"[^>]*data-hunk="0"/);

  const full = card(review, [OTHER, FLAGGED], null, null, { full: true });
  expect(full).toContain('flagged change');
  expect(full).toContain('far change');
  expect(full).toContain('other change');
  expect(full).toContain(review.html);
  expect(full).toMatch(/<button[^>]*data-full/);
});

/**
 * A flag on a whole pull request or commit points at no line, so its card shows only the comment, with the diff
 * behind the same full-diff control (#1950).
 */
test.skip('A pr or commit flag card shows its comment with the diff collapsed behind the same control', async () => {
  const card = await loadCard();
  expect(card).toBeTypeOf('function');
  if (card === undefined) {
    return;
  }
  for (const target of ['pr', 'commit']) {
    const review = flag({ target, file: null, line: null });
    const shown = card(review, [OTHER, FLAGGED], 'fedcba98');
    expect(shown).toContain(review.html);
    expect(shown).not.toContain('flagged change');
    expect(shown).not.toContain('other change');
    expect(shown).toMatch(/<button[^>]*data-full/);

    const full = card(review, [OTHER, FLAGGED], 'fedcba98', null, { full: true });
    expect(full).toContain('flagged change');
    expect(full).toContain('other change');
  }
});
