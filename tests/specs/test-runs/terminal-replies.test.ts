/**
 * The test terminal behaves like a real one where tf depends on it (#274).
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from 'curtaincall';
import { test } from 'curtaincall/vitest';

/** Pi asks for the terminal's colors and waits up to 100ms for the device-attributes reply that ends them (#274). A real terminal answers at once, so the test terminal must too, or every launch pays the wait. */
test.skip('The test terminal answers a device-attributes query, as a real terminal does', async ({ terminal }) => {
  const script = path.join(mkdtempSync(path.join(tmpdir(), 'da1-')), 'ask.mjs');
  writeFileSync(
    script,
    `process.stdin.setRawMode(true);
process.stdin.once('data', reply => { console.log('reply:', JSON.stringify(String(reply).slice(1))); process.exit(0); });
process.stdout.write('\\x1b[c');`,
  );
  const term = terminal(`node ${script}`);
  await expect(term.getByText('reply: "[?1;2c"')).toBeVisible();
});
