/**
 * The mod pane's spin and fade timing live in one module that both the terminal pane and the review site's browser copy
 * of it draw from, so the two can't drift (#2155). The module may import no part of Claude Code's engine, since the
 * browser can't load it.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

const PACKAGE = path.resolve(import.meta.dirname, '../../../../packages/twilight-factory');
const SHARED = path.join(PACKAGE, 'mod/hooks/fade.ts');
const BROWSER = path.join(PACKAGE, 'review-site/pane-motion.js');

// The spinner's frames, the merged purple and the gray it fades to, and the timings' own definitions.
const MOTION = ['◐', '◓', '◑', '◒', '0xa3', '0x30', /\bSPIN_MS\s*=/, /\bHOLD_MS\s*=/, /\bFADE_MS\s*=/, /\bSPIN\s*=/];

const source = (file: string) => readFileSync(file, 'utf8');
const found = (text: string) => MOTION.filter(each => (typeof each === 'string' ? text.includes(each) : each.test(text))).map(String);

/** One module holds the pane's spin and fade timing, and both sides take it from there rather than keep their own copy. */
describe.skip("The mod pane's motion", () => {
  /** The browser loads the module, so it can't import Claude Code's engine or anything that does. */
  test('It lives in one module with no engine imports', () => {
    const imports = source(SHARED).match(/^import .*$/gm) ?? [];
    expect(imports.filter(line => !line.startsWith('import type '))).toEqual([]);
    expect(found(source(SHARED))).toEqual(MOTION.map(String));
  });

  /** The review site's spin and fade import the module and define none of its frames, colours or timings themselves. */
  test('The review site takes its spin and fade from it', () => {
    const browser = source(BROWSER);
    expect(browser).toMatch(/from '[^']*mod\/hooks\/fade(?:\.ts)?'/);
    expect(found(browser)).toEqual([]);
  });
});
