/** Specs for the proxy's refuse hook, which lets a spec fail on any request tf sends without the x-tf-path header (#1396). */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { startProxy } from '../src/index.js';

const dir = mkdtempSync(path.join(tmpdir(), 'test-proxy-refuse-'));
mkdirSync(path.join(dir, 'api.github.com/repos/a'), { recursive: true });
writeFileSync(path.join(dir, 'api.github.com/repos/a/b.json'), '{"name":"b"}');

// #1396: a spec fails on any request its `refuse` names a reason for.
const proxy = await startProxy({
  refuse: (request, headers) => (headers['x-tf-path'] === undefined ? `no x-tf-path on ${request.method}` : undefined),
});
afterAll(() => proxy.stop());

/**
 * A refused request is still answered, so tf keeps running, and each refusal is reported once, so the spec that caused it fails and later ones don't.
 */
test.skip('refused lists each request refuse named a reason for, once, and still answers it', async () => {
  const session = proxy.session(dir);
  const bare = await session.fetch('https://api.github.com/repos/a/b');
  await session.fetch('https://api.github.com/repos/a/b', { headers: { 'x-tf-path': 'read' } });
  expect(await bare.text()).toBe('{"name":"b"}');
  expect(proxy.refused?.()).toEqual(['no x-tf-path on GET: GET https://api.github.com/repos/a/b']);
  expect(proxy.refused()).toEqual([]);
});
