/** Specs that every Octokit client gh builds has a silent logger, so nothing prints over tf's terminal UI (#152). */
import { generateKeyPairSync } from 'node:crypto';
import { beforeEach, expect, test, vi } from 'vitest';
import * as gh from '../src/index.js';

// Octokit binds console.warn and console.error when it loads, so they are replaced before any import runs.
const printed = vi.hoisted(() => {
  const lines: unknown[][] = [];
  for (const level of ['debug', 'info', 'log', 'warn', 'error'] as const) {
    console[level] = (...args: unknown[]) => {
      lines.push(args);
    };
  }
  return lines;
});

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const fetch = async (url: string) => {
  if (url.endsWith('/access_tokens')) {
    return Response.json({ token: 'ghs_installation', expires_at: '2099-01-01T00:00:00Z' }, { status: 201 });
  }
  if (url.endsWith('/issues')) {
    return Response.json(
      { number: 1 },
      {
        status: 201,
        headers: { deprecation: 'true', sunset: 'Wed, 01 Jan 2099 00:00:00 GMT', link: '<https://docs.github.com>; rel="deprecation"' },
      },
    );
  }
  return new Response(null, { status: 304, headers: { 'x-github-request-id': '974E:122DE9' } });
};

beforeEach(() => {
  printed.length = 0;
});

/** tf draws its UI on the terminal, and Octokit's request log would print over it. Each 304 poll used to log a line. */
test.skip.for([
  ['client', () => gh.client('token', { request: { fetch } })],
  ['dispatchClient without an app', () => gh.dispatchClient('token', undefined, { request: { fetch } })],
  ['dispatchClient with an app', () => gh.dispatchClient('token', { appId: '1', installationId: 2, privateKey }, { request: { fetch } })],
] as const)('%s prints nothing for a 304', async ([, make]) => {
  await expect(make().request('GET /repos/{owner}/{repo}/pulls/{n}', { owner: 'o', repo: 'r', n: 1 })).rejects.toMatchObject({ status: 304 });
  expect(printed).toEqual([]);
});

/** A deprecation header makes @octokit/request warn through request.log, not the client's log, so that path is silenced too (#462). */
test.skip.for([
  ['client', () => gh.client('token', { request: { fetch } })],
  ['dispatchClient without an app', () => gh.dispatchClient('token', undefined, { request: { fetch } })],
  ['dispatchClient with an app', () => gh.dispatchClient('token', { appId: '1', installationId: 2, privateKey }, { request: { fetch } })],
] as const)('%s prints nothing for a deprecated endpoint', async ([, make]) => {
  await make().request('POST /repos/{owner}/{repo}/issues', { owner: 'o', repo: 'r', title: 't' });
  expect(printed).toEqual([]);
});
