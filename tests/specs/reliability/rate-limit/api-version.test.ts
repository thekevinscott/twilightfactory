/**
 * The GitHub API version tf asks for, as GitHub sees it: the header on each request tf's loop sends, logged by the test proxy
 * (#2378). GitHub answers a request without it with its default version, whose shapes tf doesn't read.
 */
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

/** Once tf has read GitHub a few times, every request it sent to api.github.com names version 2026-03-10. */
test('Every request tf sends to GitHub names API version 2026-03-10', async ({ terminal }) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-api-version-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/state/waiting', import.meta.url)), dir, { recursive: true });
  writeFileSync(path.join(dir, 'api.github.com/repos/thekevinscott/twilightfactory/issues.json'), '[]');
  const { log } = await proxyRequests();
  await startTf(terminal, { fixture: dir, log, env: { GH_TOKEN: 'gho_api_version', TF_REFRESH_MS: '200', TF_POLL_MS: '200' } });
  const github = () => requestLog(log).filter(({ url }) => url.startsWith('https://api.github.com/'));
  await expect.poll(() => github().length, { timeout: 30_000 }).toBeGreaterThanOrEqual(10);
  const versions = new Set(github().map(({ headers }) => headers['x-github-api-version']));
  expect([...versions]).toEqual(['2026-03-10']);
}, 60_000);
