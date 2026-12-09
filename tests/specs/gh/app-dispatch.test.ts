/**
 * Dispatching test runs as a GitHub App when one is configured, and reading the app's config (#101). These ran only in packages/gh's own tests, which CI no longer runs, so they live here now (#2363).
 */
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as gh from 'twilight-gh';
import { expect, test } from 'vitest';
import { incident } from '../../incidents.ts';

const repo = 'owner/name';
const api = 'https://api.github.com';

// GitHub hands out app keys as PKCS#1; this one is made per run and never leaves the test.
const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

interface Request {
  method: string;
  url: string;
  authorization: string;
}

const fakeGitHub = () => {
  const requests: Request[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    requests.push({ method: init.method ?? 'GET', url, authorization: headers.get('authorization') ?? '' });
    if (url.endsWith('/access_tokens')) {
      return Response.json({ token: 'ghs_installation', expires_at: '2099-01-01T00:00:00Z', permissions: { actions: 'write' } }, { status: 201 });
    }
    return new Response(null, { status: 204 });
  };
  return { fetch, requests };
};

const app: gh.AppConfig = { appId: '123', installationId: 456, privateKey };

/** With no app, tf dispatches as the user, so a repo without an app still runs its tests. */
test('dispatchClient uses the user token when no app is configured', async () => {
  const { fetch, requests } = fakeGitHub();
  await gh.startRun(gh.dispatchClient('gho_user', undefined, { request: { fetch } }), repo, 'plain');
  expect(requests).toEqual([{ method: 'POST', url: `${api}/repos/${repo}/actions/workflows/tests.yml/dispatches`, authorization: 'token gho_user' }]);
});

/** With an app, the dispatch uses the installation token, so runs are started by the app and not by the user. */
test("dispatchClient dispatches with the app's installation token when an app is configured", async () => {
  const { fetch, requests } = fakeGitHub();
  await gh.startRun(gh.dispatchClient('gho_user', app, { request: { fetch } }), repo, 'plain');
  expect(requests.map(({ method, url }) => `${method} ${url}`)).toEqual([
    `POST ${api}/app/installations/456/access_tokens`,
    `POST ${api}/repos/${repo}/actions/workflows/tests.yml/dispatches`,
  ]);
  expect(requests[0]?.authorization).toMatch(/^bearer ey/);
  expect(requests[1]?.authorization).toBe('token ghs_installation');
});

/** An app not installed on the repo gets a 403. tf retries with the user token so the run still starts. */
test("dispatchClient falls back to the user token on a repo the app's installation doesn't cover", async () => {
  const { fetch: base, requests } = fakeGitHub();
  const fetch = async (url: string, init: RequestInit) => {
    const response = await base(url, init);
    const denied = url.endsWith('/dispatches') && new Headers(init.headers).get('authorization') === 'token ghs_installation';
    return denied ? Response.json({ message: 'Resource not accessible by integration' }, { status: 403 }) : response;
  };
  await gh.startRun(gh.dispatchClient('gho_user', app, { request: { fetch } }), repo, 'plain');
  expect(requests.map(({ method, url, authorization }) => `${method} ${url} ${authorization.split(' ')[1]?.slice(0, 4)}`)).toEqual([
    `POST ${api}/app/installations/456/access_tokens eyJh`,
    `POST ${api}/repos/${repo}/actions/workflows/tests.yml/dispatches ghs_`,
    `POST ${api}/repos/${repo}/actions/workflows/tests.yml/dispatches gho_`,
  ]);
});

/** A dispatcher that already holds its installation token still settles on the user-token fallback. It once hung main's first GO (#1570). */
test(
  "dispatchClient's fallback to the user token settles once the installation token is already minted (#1570)",
  incident('2026-12-07-main-hung-on-first-go'),
  async () => {
    const { fetch: base, requests } = fakeGitHub();
    const fetch = async (url: string, init: RequestInit) => {
      const response = await base(url, init);
      const denied = url.endsWith('/dispatches') && new Headers(init.headers).get('authorization') === 'token ghs_installation';
      return denied ? Response.json({ message: 'Resource not accessible by integration' }, { status: 403 }) : response;
    };
    const dispatcher = gh.dispatchClient('gho_user', app, { request: { fetch } });
    await dispatcher.request('GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}', { owner: 'owner', repo: 'name', workflow_id: 'tests.yml' });
    const pending = new Promise(resolve => {
      setTimeout(resolve, 3000, 'still pending');
    });
    expect(await Promise.race([gh.startRun(dispatcher, repo, 'plain').then(() => 'settled'), pending])).toBe('settled');
    expect(requests.map(({ method, url, authorization }) => `${method} ${url} ${authorization.split(' ')[1]?.slice(0, 4)}`)).toEqual([
      `POST ${api}/app/installations/456/access_tokens eyJh`,
      `GET ${api}/repos/${repo}/actions/workflows/tests.yml ghs_`,
      `POST ${api}/repos/${repo}/actions/workflows/tests.yml/dispatches ghs_`,
      `POST ${api}/repos/${repo}/actions/workflows/tests.yml/dispatches gho_`,
    ]);
  },
);

const configDir = () => mkdtempSync(path.join(tmpdir(), 'tf-app-'));

/** No config file means no app, not an error. */
test('readAppConfig is undefined when there is no config file', async () => {
  expect(await gh.readAppConfig(path.join(configDir(), 'github-app.json'))).toBeUndefined();
});

/** The key file sits next to the config by default, so the config holds only ids. */
test('readAppConfig reads the ids and the key next to the config file', async () => {
  const dir = configDir();
  writeFileSync(path.join(dir, 'github-app.pem'), privateKey);
  writeFileSync(path.join(dir, 'github-app.json'), JSON.stringify({ appId: 123, installationId: 456 }));
  expect(await gh.readAppConfig(path.join(dir, 'github-app.json'))).toEqual({ appId: '123', installationId: 456, privateKey });
});

/** privateKeyPath lets the key live somewhere else, such as a secrets folder. */
test('readAppConfig reads the key from privateKeyPath', async () => {
  const dir = configDir();
  const keyFile = path.join(configDir(), 'elsewhere.pem');
  writeFileSync(keyFile, privateKey);
  writeFileSync(path.join(dir, 'github-app.json'), JSON.stringify({ appId: 123, installationId: 456, privateKeyPath: keyFile }));
  expect((await gh.readAppConfig(path.join(dir, 'github-app.json')))?.privateKey).toBe(privateKey);
});

/** A broken config fails loudly and names what is wrong, so a typo doesn't quietly fall back to the user token. */
test.for([
  ['not JSON', '{', undefined, /github-app\.json/],
  ['no appId', JSON.stringify({ installationId: 456 }), privateKey, /appId/],
  ['no installationId', JSON.stringify({ appId: 123 }), privateKey, /installationId/],
  ['no key file', JSON.stringify({ appId: 123, installationId: 456 }), undefined, /github-app\.pem/],
  ['a key file that is not a key', JSON.stringify({ appId: 123, installationId: 456 }), 'hello', /private key/],
] as const)('readAppConfig rejects a config with %s', async ([, config, key, message]) => {
  const dir = configDir();
  writeFileSync(path.join(dir, 'github-app.json'), config);
  if (key !== undefined) {
    writeFileSync(path.join(dir, 'github-app.pem'), key);
  }
  await expect(gh.readAppConfig(path.join(dir, 'github-app.json'))).rejects.toThrow(message);
});
