/** Auto mode and the mod's follow-up restarts are gone (#810). */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

const help = async () => (await promisify(execFile)(cli[0], [...cli.slice(1), '--help'], { encoding: 'utf8' })).stdout;

/** The issue machine starts agents on claimed issues (#781), so `tf --help` lists neither `auto` nor `follow-up`. */
test.skip('It has no auto or follow-up command', async () => {
  const text = await help();
  expect(text).toContain('dispatch');
  expect(text).not.toMatch(/^\s+auto\b/mu);
  expect(text).not.toMatch(/^\s+follow-up\b/mu);
});
