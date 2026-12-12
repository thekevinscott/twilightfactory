/**
 * The proxy logs each request's headers and can hold an answer back, so tf's specs can check a header tf sends and stall
 * GitHub past a client's timeout (#2378).
 */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { startProxy, type Proxy as TestProxy } from '../src/index.js';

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
const [url, headers] = process.argv.slice(1);
const response = await fetch(url, { headers: JSON.parse(headers) });
console.log(JSON.stringify({ status: response.status, body: await response.text() }));`;

const fetchThrough = async (env: Record<string, string>, url: string, headers: Record<string, string> = {}) => {
  const { stdout } = await promisify(execFile)('node', ['--input-type=module', '-e', script, url, JSON.stringify(headers)], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return JSON.parse(stdout) as { status: number; body: string };
};

/** A running proxy, reached from a child process over HTTPS as tf's specs reach it. */
describe.skip('startProxy', () => {
  let proxy: TestProxy;
  beforeAll(async () => {
    proxy = await startProxy();
  });
  afterAll(async () => {
    await proxy.stop();
  });

  /** A spec checks a header tf sends, such as the GitHub API version, from the request log. Names are lowercase, as Node sends them. */
  test('it records every request header, by lowercase name', async () => {
    const session = proxy.session(fixtureFolder({ 'api.github.com/repos/a/b.json': '{"name":"b"}' }));
    await fetchThrough(session.env, 'https://api.github.com/repos/a/b', { 'X-GitHub-Api-Version': '2026-03-10', authorization: 'token gho_test' });
    expect(session.requests[0]?.headers).toMatchObject({ 'x-github-api-version': '2026-03-10', authorization: 'token gho_test' });
  });

  /** A `<fixture>.delay.json` holds the ms the proxy waits before it answers, so a spec can stall GitHub past a client's timeout. */
  test('a <file>.delay.json next to a fixture holds its answer back that many ms', async () => {
    const session = proxy.session(
      fixtureFolder({
        'api.github.com/repos/a/slow.json': '"late"',
        'api.github.com/repos/a/slow.delay.json': '1500',
      }),
    );
    const started = Date.now();
    expect(await fetchThrough(session.env, 'https://api.github.com/repos/a/slow')).toEqual({ status: 200, body: '"late"' });
    expect(Date.now() - started).toBeGreaterThanOrEqual(1500);
  });
});
