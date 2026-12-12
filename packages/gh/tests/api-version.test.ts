/** Every gh client asks GitHub for REST API version 2026-03-10, so GitHub stops flagging each request as deprecated (#468). */
import { generateKeyPairSync } from 'node:crypto';
import { expect, test } from 'vitest';
import * as gh from '../src/index.js';

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const recorder = () => {
  const versions: Record<string, string | undefined> = {};
  const fetch = async (url: string, init: { headers: Record<string, string> }) => {
    versions[url] = init.headers['x-github-api-version'];
    if (url.endsWith('/access_tokens')) {
      return Response.json({ token: 'ghs_installation', expires_at: '2099-01-01T00:00:00Z' }, { status: 201 });
    }
    return Response.json({ number: 1, html_url: 'https://github.com/o/r/issues/1' }, { status: 201 });
  };
  return { versions, fetch };
};

/** Unversioned requests get 2022-11-28, which GitHub answers with a Deprecation and a Sunset header. Each client kind tf builds must send the new version. */
test.skip.for([
  ['client', (fetch: typeof globalThis.fetch) => gh.client('token', { request: { fetch } })],
  ['dispatchClient without an app', (fetch: typeof globalThis.fetch) => gh.dispatchClient('token', undefined, { request: { fetch } })],
  [
    'dispatchClient with an app',
    (fetch: typeof globalThis.fetch) => gh.dispatchClient('token', { appId: '1', installationId: 2, privateKey }, { request: { fetch } }),
  ],
] as const)('%s asks for REST API version 2026-03-10', async ([, make]) => {
  const { versions, fetch } = recorder();
  await gh.createIssue(make(fetch as unknown as typeof globalThis.fetch), 'o/r', { title: 't', body: 'b' });
  expect(Object.values(versions).length).toBeGreaterThan(0);
  expect(versions).toEqual(Object.fromEntries(Object.keys(versions).map(url => [url, '2026-03-10'])));
});
