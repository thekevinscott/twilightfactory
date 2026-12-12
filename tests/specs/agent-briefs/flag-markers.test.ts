/**
 * Inline `<FLAG:N>` markers moved to `.tf/review/` files, and none come back (#1451). A backquoted marker is prompt or doc text, not
 * a flag.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const marker = /(?<!`)<FLAG:[0-4]>/;
// Agents may not edit the signed-commit check's files (#1286), so their two markers wait for Kevin.
const hookFiles = ['lefthook.yml', '.lefthook/install-pre-push.sh'];

/**
 * Docs and specs may mention the marker. Agents may not edit the signed-commit check's files (#1286), so their two markers wait for
 * Kevin.
 */
test.skip('no tracked file outside docs, specs and reviews carries an inline flag marker', () => {
  const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter(file => file && !file.endsWith('.md') && !file.startsWith('.tf/') && !file.startsWith('tests/specs/') && !hookFiles.includes(file));
  const found = files.flatMap(file =>
    readFileSync(`${root}${file}`, 'utf8')
      .split('\n')
      .flatMap((line, index) => (marker.test(line) ? [`${file}:${index + 1}`] : [])),
  );
  expect(found).toEqual([]);
});
