/**
 * The mod pane's labels, icons and colour rules live in one module that both the terminal pane and the review site's
 * browser copy of it draw from, so the two can't drift (#2124). The module may import no part of Claude Code's engine,
 * since the browser can't load it.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

const PACKAGE = path.resolve(import.meta.dirname, '../../../../packages/twilight-factory');
const SHARED = path.join(PACKAGE, 'mod/hooks/pane-look.ts');
const BROWSER = path.join(PACKAGE, 'review-site/mod-pane.js');
const MOD_ROWS = ['format.ts', 'table.ts', 'columns.tsx', 'status-row.tsx', 'issue-list.tsx'].map(name => path.join(PACKAGE, 'mod/hooks', name));

// What the status row and the issue list show: row icons, main's tones, the dots, the progress bar and their words.
const LOOK = [
  '✅',
  '🚫',
  '🙋',
  '🟡',
  '🩹',
  '⏳',
  '❌',
  '🚀',
  '🏷️',
  '📦',
  '🟢',
  '🔵',
  '🟠',
  '🔴',
  '🤖',
  '⚙',
  '●',
  '◯',
  '▰',
  'tests due',
  'release due',
  'delivering',
];

const source = (file: string) => readFileSync(file, 'utf8');

/** One module holds the pane's look, and both sides take it from there rather than keep their own copy. */
describe.skip("The mod pane's look", () => {
  /** The browser loads the module, so it can't import Claude Code's engine or anything that does. */
  test('It lives in one module with no engine imports', () => {
    expect(existsSync(SHARED)).toBe(true);
    const imports = source(SHARED).match(/^import .*$/gm) ?? [];
    expect(imports.filter(line => !line.startsWith('import type '))).toEqual([]);
    for (const glyph of LOOK) {
      expect(source(SHARED), glyph).toContain(glyph);
    }
  });

  /** The review site's pane imports the module and spells none of its labels or icons itself. */
  test('The review site draws the pane from it', () => {
    const browser = source(BROWSER);
    expect(browser).toMatch(/from '[^']*mod\/hooks\/pane-look(?:\.ts)?'/);
    expect(LOOK.filter(glyph => browser.includes(glyph))).toEqual([]);
  });

  /** The terminal pane's status row and issue list import the module and spell none of its labels or icons themselves. */
  test('The mod draws the pane from it', () => {
    const found = MOD_ROWS.flatMap(file => LOOK.filter(glyph => source(file).includes(glyph)).map(glyph => `${path.basename(file)}: ${glyph}`));
    expect(found).toEqual([]);
  });
});
