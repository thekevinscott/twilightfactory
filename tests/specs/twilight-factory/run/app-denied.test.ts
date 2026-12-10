/**
 * tf still starts a run when its GitHub App's installation doesn't cover the repo: GitHub denies the app's dispatch
 * and tf sends it again with the user's token. That fallback once hung on itself and main went six hours without a
 * test run (incident 2026-12-07-main-hung-on-first-go, #1570, #1574). This drives tf from outside, on a fixture where
 * the app's dispatch gets a 403, and took over from packages/gh's unit test, which CI no longer runs (#2363).
 */
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';
import { incident } from '../../../incidents.ts';

const isDispatch = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches');

// A throwaway key made for this run; the proxy never checks the signature.
const appConfig = () => {
  const config = mkdtempSync(path.join(tmpdir(), 'tf-config-'));
  const dir = path.join(config, 'twilightfactory');
  mkdirSync(dir);
  writeFileSync(path.join(dir, 'github-app.json'), JSON.stringify({ appId: 123, installationId: 456 }));
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  writeFileSync(path.join(dir, 'github-app.pem'), privateKey);
  return config;
};

/** The app's dispatch is denied, and the same dispatch follows with the user's token, so main's run still starts. */
test("It starts the run with the user token when GitHub denies the app's dispatch", incident('2026-12-07-main-hung-on-first-go'), async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, { fixture: 'run/go-plain-app-denied', log: requests.log, env: { GH_TOKEN: 'gho_run', XDG_CONFIG_HOME: appConfig() } });
  await requests.next(request => isDispatch(request) && request.authorization === 'token gho_run');
  expect(
    requestLog(requests.log)
      .filter(isDispatch)
      .map(request => request.authorization),
  ).toEqual(['token ghs_fromapp', 'token gho_run']);
});
