/**
 * Specs for test-proxy, the HTTPS proxy that serves fixture files to code running in a child process, where in-process mocks can't reach (#65). They cover fixture lookup, sessions and record mode.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { findFixture, launch, startProxy, type Proxy as TestProxy } from '../src/index.js';

const fixtureFolder = (files: Record<string, string>) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'test-proxy-fixture-'));
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), body);
  }
  return dir;
};

// Each request runs in a child process, the way the proxy is used.
const script = `
const [url, method, body] = process.argv.slice(1);
const response = await fetch(url, { method, body: body || undefined, headers: { authorization: 'token gho_test' } });
console.log(JSON.stringify({ status: response.status, body: await response.text() }));`;

const fetchThrough = async (env: Record<string, string>, url: string, { method = 'GET', body = '' } = {}) => {
  const { stdout } = await promisify(execFile)('node', ['--input-type=module', '-e', script, url, method, body], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return JSON.parse(stdout) as { status: number; body: string };
};

/** How a request URL maps to a fixture file. Every tf spec that touches GitHub depends on these rules. */
describe.skip('findFixture', () => {
  const dir = fixtureFolder({
    'api.github.com/repos/a/b.json': '{"name":"b"}',
    'api.github.com/repos/a/b/dispatches.204.json': '',
    'api.github.com/repos/a/missing.404.json': '{"message":"Not Found"}',
  });

  /** The plain file answers with status 200, the common case for a GitHub read. */
  test('it answers 200 from <path>.json', () => {
    const found = findFixture(dir, 'https://api.github.com/repos/a/b');
    expect(found?.status).toBe(200);
    expect(found?.body.toString()).toBe('{"name":"b"}');
  });

  /** A status in the file name lets a fixture stand for an error or an empty 204, with no extra config. */
  test('it answers the status named in <path>.<status>.json', () => {
    expect(findFixture(dir, 'https://api.github.com/repos/a/missing')?.status).toBe(404);
    expect(findFixture(dir, 'https://api.github.com/repos/a/b/dispatches')?.status).toBe(204);
  });

  /** A request with params still finds the bare fixture, so a spec needn't list every query GitHub clients add. */
  test('it ignores the query string', () => {
    expect(findFixture(dir, 'https://api.github.com/repos/a/b?per_page=1')?.status).toBe(200);
  });

  /** A fixture can narrow to a query, and the one with the most matching params wins, so one path can answer open and closed lists apart. */
  test('a <path>?<query>.json answers a request carrying that query, in any order and among other params', () => {
    const pulls = fixtureFolder({
      'api.github.com/repos/a/b/pulls.json': '"any"',
      'api.github.com/repos/a/b/pulls?state=closed.json': '"closed"',
      'api.github.com/repos/a/b/pulls?state=closed&per_page=1.json': '"one closed"',
      'api.github.com/repos/a/b/pulls?state=all.404.json': '"none"',
    });
    const answer = (url: string) => findFixture(pulls, url)?.body.toString();
    expect(answer('https://api.github.com/repos/a/b/pulls?state=closed&per_page=100')).toBe('"closed"');
    expect(answer('https://api.github.com/repos/a/b/pulls?per_page=1&state=closed')).toBe('"one closed"');
    expect(answer('https://api.github.com/repos/a/b/pulls?state=open')).toBe('"any"');
    expect(answer('https://api.github.com/repos/a/b/pulls')).toBe('"any"');
    expect(findFixture(pulls, 'https://api.github.com/repos/a/b/pulls?state=all')?.status).toBe(404);
  });

  /** All GraphQL goes to one URL, so the operation name and variables are what tell queries apart. */
  test('a GraphQL request picks <path>#<operation>.json by its operation name, and ?<variables> by its variables', () => {
    const operations = fixtureFolder({
      'api.github.com/graphql.json': '"anonymous"',
      'api.github.com/graphql#ClosingIssues.json': '"closes"',
      'api.github.com/graphql#ClosingIssues?number=42.json': '"closes 42"',
      'api.github.com/graphql#EnableAutoMerge.json': '"merge"',
    });
    const graphql = (query: string, variables: Record<string, unknown> = {}, operationName?: string) =>
      findFixture(operations, 'https://api.github.com/graphql', { body: JSON.stringify({ query, variables, operationName }) })?.body.toString();
    expect(graphql('query ClosingIssues($number: Int!) { x }', { number: 41 })).toBe('"closes"');
    expect(graphql('query ClosingIssues($number: Int!) { x }', { number: 42, owner: 'a' })).toBe('"closes 42"');
    // biome-ignore lint/security/noSecrets: an operation name, not a secret
    expect(graphql('\nmutation EnableAutoMerge($id: ID!) { x }')).toBe('"merge"');
    expect(graphql('query { x }', {}, 'EnableAutoMerge')).toBe('"merge"');
    expect(graphql('query($owner: String!) { x }')).toBe('"anonymous"');
    expect(graphql('query Other { x }')).toBe('"anonymous"');
  });

  /** Queries that define a fragment first still match by their operation, not fall back to the anonymous answer. */
  test('a GraphQL query that opens with a fragment definition still picks <path>#<operation>.json', () => {
    const operations = fixtureFolder({
      'api.github.com/graphql.json': '"anonymous"',
      'api.github.com/graphql#RepositoryInfo.json': '"repo"',
    });
    const graphql = (query: string) =>
      findFixture(operations, 'https://api.github.com/graphql', { body: JSON.stringify({ query, variables: {} }) })?.body.toString();
    expect(graphql('fragment repo on Repository { id }\nquery RepositoryInfo($owner: String!) { repository { ...repo } }')).toBe('"repo"');
    expect(graphql('fragment repo on Repository { id }\nquery { repository { ...repo } }')).toBe('"anonymous"');
  });

  /** Headers come from a side file, so a spec can fake a rate limit with its reset time. */
  test('a <file>.headers.json next to a fixture adds its headers to the answer', () => {
    const limited = fixtureFolder({
      'api.github.com/repos/a/b/issues.403.json': '{"message":"API rate limit exceeded"}',
      'api.github.com/repos/a/b/issues.403.headers.json': JSON.stringify({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1796151481' }),
    });
    const found = findFixture(limited, 'https://api.github.com/repos/a/b/issues');
    expect(found?.status).toBe(403);
    expect(found?.headers).toEqual({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1796151481' });
    expect(findFixture(dir, 'https://api.github.com/repos/a/b')?.headers).toEqual({});
  });

  /** No file means no answer, so a missing fixture shows up instead of passing by accident. */
  test('it finds nothing for a path with no file', () => {
    expect(findFixture(dir, 'https://api.github.com/repos/a/none')).toBeUndefined();
    expect(findFixture(dir, 'https://example.com/x')).toBeUndefined();
  });
});

/** The running proxy, reached the way tf's specs use it: from a child process over HTTPS. */
describe.skip('startProxy', () => {
  let proxy: TestProxy;
  const dir = fixtureFolder({
    'api.github.com/repos/a/b.json': '{"name":"b"}',
    'api.github.com/repos/a/missing.404.json': '{"message":"Not Found"}',
    'api.github.com/repos/a/b/dispatches.204.json': '',
  });
  beforeAll(async () => {
    proxy = await startProxy();
  });
  afterAll(async () => {
    await proxy.stop();
  });

  /** A child process trusts the proxy's certificate and gets the fixture body and status as GitHub would send them. */
  test('a child process gets the fixture over HTTPS', async () => {
    const session = proxy.session(dir);
    expect(await fetchThrough(session.env, 'https://api.github.com/repos/a/b')).toEqual({ status: 200, body: '{"name":"b"}' });
    expect((await fetchThrough(session.env, 'https://api.github.com/repos/a/missing')).status).toBe(404);
  });

  /** A 502 that names the URL tells the spec author which fixture to add. */
  test('a missing fixture answers 502 and names the URL', async () => {
    const session = proxy.session(dir);
    expect(await fetchThrough(session.env, 'https://api.github.com/repos/a/none')).toEqual({
      status: 502,
      body: 'no fixture for https://api.github.com/repos/a/none',
    });
  });

  /** Specs assert on what tf sent, so each request keeps its method, URL, token, headers and body. */
  test('it records each request with its method, URL, authorization, headers and body', async () => {
    const session = proxy.session(dir);
    await fetchThrough(session.env, 'https://api.github.com/repos/a/b');
    await fetchThrough(session.env, 'https://api.github.com/repos/a/b/dispatches', { method: 'POST', body: '{"ref":"main"}' });
    const headers = expect.objectContaining({ authorization: 'token gho_test' });
    expect(session.requests).toEqual([
      { method: 'GET', url: 'https://api.github.com/repos/a/b', authorization: 'token gho_test', headers, body: '' },
      { method: 'POST', url: 'https://api.github.com/repos/a/b/dispatches', authorization: 'token gho_test', headers, body: '{"ref":"main"}' },
    ]);
  });

  /** Parallel specs share one proxy, so one session must never see another's traffic or fixtures. */
  test('sessions see only their own requests and fixtures', async () => {
    const one = proxy.session(dir);
    const two = proxy.session(fixtureFolder({ 'api.github.com/repos/a/b.json': '{"name":"two"}' }));
    expect((await fetchThrough(two.env, 'https://api.github.com/repos/a/b')).body).toBe('{"name":"two"}');
    expect(one.requests).toEqual([]);
    expect(two.requests).toHaveLength(1);
  });

  /** Numbered steps fake a value that changes between polls, such as a pull request going from dirty to clean. Each session counts its own steps. */
  test('<path>@<n>.json files answer one per request in order, and the last one repeats', async () => {
    const steps = fixtureFolder({
      'llm.fixture/v1/chat/completions@1.json': '"tool call"',
      'llm.fixture/v1/chat/completions@2.json': '"stop"',
      'api.github.com/repos/a/b/pulls/7@1.json': '"dirty"',
      'api.github.com/repos/a/b/pulls/7@2.json': '"clean"',
      'api.github.com/repos/a/b/pulls/8@1.json': '"first"',
      'api.github.com/repos/a/b/pulls/8@2.404.json': '"gone"',
    });
    const session = proxy.session(steps);
    const other = proxy.session(steps);
    const completion = async (env: Record<string, string>) =>
      (await fetchThrough(env, 'https://llm.fixture/v1/chat/completions', { method: 'POST', body: '{}' })).body;
    expect(await completion(session.env)).toBe('"tool call"');
    expect((await fetchThrough(session.env, 'https://api.github.com/repos/a/b/pulls/7')).body).toBe('"dirty"');
    expect(await completion(session.env)).toBe('"stop"');
    expect(await completion(session.env)).toBe('"stop"');
    expect((await fetchThrough(session.env, 'https://api.github.com/repos/a/b/pulls/7')).body).toBe('"clean"');
    expect(await completion(other.env)).toBe('"tool call"');
    expect((await fetchThrough(session.env, 'https://api.github.com/repos/a/b/pulls/8')).status).toBe(200);
    expect(await fetchThrough(session.env, 'https://api.github.com/repos/a/b/pulls/8')).toEqual({ status: 404, body: '"gone"' });
  });

  /** A named session can be picked up again later, such as by a spec that switches fixtures mid-run. */
  test('session(fixture, id) reuses the session with that id', async () => {
    const first = proxy.session(undefined, 'named');
    const second = proxy.session(dir, 'named');
    expect(second).toBe(first);
    expect((await fetchThrough(first.env, 'https://api.github.com/repos/a/b')).status).toBe(200);
  });

  /** next lets a spec wait for tf to make a call, such as a dispatch, without polling. */
  test('next resolves on the first matching request as it arrives', async () => {
    const session = proxy.session(dir);
    const dispatch = session.next(({ method }) => method === 'POST');
    await fetchThrough(session.env, 'https://api.github.com/repos/a/b');
    await fetchThrough(session.env, 'https://api.github.com/repos/a/b/dispatches', { method: 'POST', body: '{"ref":"main"}' });
    expect((await dispatch).body).toBe('{"ref":"main"}');
  });

  /** A request that came before the wait still counts, so the spec has no race with tf. */
  test('next resolves at once on a request that has already arrived', async () => {
    const session = proxy.session(dir);
    await fetchThrough(session.env, 'https://api.github.com/repos/a/b');
    expect((await session.next(({ url }) => url.endsWith('/a/b'))).method).toBe('GET');
  });

  /** A spec that swaps fixtures as soon as a request lands must not change the answer to that request. */
  test('next resolves after the answer is sent, so a fixture switch right after it leaves that answer alone', async () => {
    const session = proxy.session(dir);
    const answer = fetchThrough(session.env, 'https://api.github.com/repos/a/b');
    await session.next(({ url }) => url.endsWith('/a/b'));
    proxy.session(fixtureFolder({ 'api.github.com/repos/a/b.json': '{"name":"switched"}' }), session.id);
    expect((await answer).body).toBe('{"name":"b"}');
  });

  /** Code in the test's own process can use the same fixtures and request log through session.fetch. */
  test('session.fetch reaches the fixture over HTTPS in-process and logs to the session', async () => {
    const session = proxy.session(dir);
    const other = proxy.session(fixtureFolder({ 'api.github.com/repos/a/b.json': '{"name":"other"}' }));
    const response = await session.fetch('https://api.github.com/repos/a/b/dispatches', {
      method: 'POST',
      body: '{"ref":"main"}',
      headers: { authorization: 'token gho_test' },
    });
    expect(response.status).toBe(204);
    expect(await (await other.fetch('https://api.github.com/repos/a/b')).text()).toBe('{"name":"other"}');
    const headers = expect.objectContaining({ authorization: 'token gho_test' });
    expect(session.requests).toEqual([
      { method: 'POST', url: 'https://api.github.com/repos/a/b/dispatches', authorization: 'token gho_test', headers, body: '{"ref":"main"}' },
    ]);
    expect(other.requests.map(({ url }) => url)).toEqual(['https://api.github.com/repos/a/b']);
  });

  /** launch hands the command the proxy URL and CA file, so the child's HTTPS goes through the proxy. */
  test("launch runs the command with the session's proxy env", async () => {
    const session = proxy.session(dir);
    const calls: [string, { env: Record<string, string>; cols?: number }][] = [];
    launch(
      (command: string, options: { env: Record<string, string>; cols?: number }) => {
        calls.push([command, options]);
      },
      ['node', 'cli.js'],
      session,
      { env: { GH_TOKEN: 'x' }, cols: 80 },
    );
    expect(calls).toEqual([['node cli.js', { cols: 80, env: { ...session.env, GH_TOKEN: 'x' } }]]);
    expect(session.env.HTTPS_PROXY).toMatch(/^http:\/\/metadata:.+@127\.0\.0\.1:\d+$/);
    expect(readFileSync(session.env.NODE_EXTRA_CA_CERTS!, 'utf8')).toContain('BEGIN CERTIFICATE');
  });
});

/** Record mode, used to capture real answers as new fixtures. */
describe.skip('record mode', () => {
  /** Record mode passes requests on to the real server and writes each JSON answer where a fixture lookup would find it. */
  test('it passes requests through and saves 200 JSON answers under the host and path', async () => {
    const upstream = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ path: req.url }));
    });
    await new Promise<void>(resolve => {
      upstream.listen(0, '127.0.0.1', resolve);
    });
    const recordings = mkdtempSync(path.join(tmpdir(), 'test-proxy-recordings-'));
    const proxy = await startProxy({ mode: 'record', recordings });
    try {
      const session = proxy.session();
      const { port } = upstream.address() as AddressInfo;
      const answer = await fetchThrough(session.env, `http://127.0.0.1:${port}/repos/a/b?x=1`);
      expect(JSON.parse(answer.body)).toEqual({ path: '/repos/a/b?x=1' });
      expect(session.requests.map(({ url }) => url)).toEqual([`http://127.0.0.1:${port}/repos/a/b?x=1`]);
      expect(JSON.parse(readFileSync(path.join(recordings, `127.0.0.1:${port}`, 'repos/a/b.json'), 'utf8'))).toEqual({ path: '/repos/a/b?x=1' });
    } finally {
      await proxy.stop();
      upstream.close();
    }
  });
});
