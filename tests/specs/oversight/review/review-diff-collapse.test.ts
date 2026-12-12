/**
 * Kevin, #1933: "In review, files should be collapsible. Put a little accordion in the top left."
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);

type DiffView = (review: Record<string, unknown>, files: unknown[]) => string;

const FILE = {
  path: 'src/a.ts',
  hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: 'add', old: null, new: 1, text: 'added' }] }],
  lines: ['added'],
};

/** Every file opens expanded, and its chevron turns with the accordion. */
test.skip("Each file in a review card's diff collapses under an accordion toggle at the top left of its header", async () => {
  const { diffView } = (await import(new URL('diff.js', site).href)) as { diffView: DiffView };
  const drawn = diffView({ target: 'commit' }, [FILE, { ...FILE, path: 'src/b.ts' }]);

  const files = drawn.match(/<details class="diff" open>[\s\S]*?<\/details>/g) ?? [];
  expect(files).toHaveLength(2);
  for (const file of files) {
    expect(file).toMatch(
      /^<details class="diff" open>\s*<summary[^>]*>\s*<span class="chevron"[^>]*><\/span>\s*<code>src\/[ab]\.ts<\/code>\s*<\/summary>\s*<table>/,
    );
  }

  const css = readFileSync(new URL('style.css', site), 'utf8');
  expect(css).toMatch(/\.diff\[open\][^{]*\.chevron[^{]*\{[^}]*rotate/);
});
