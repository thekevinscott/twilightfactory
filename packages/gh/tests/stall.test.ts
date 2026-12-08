import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import * as gh from '../src/index.js';

const aborted = (signal: AbortSignal | null | undefined) =>
  new Promise<never>((_, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason));
  });

// The first answer stalls, before its headers or partway through its body; every later one comes back at once.
const stallsOnce = (where: 'headers' | 'body') => {
  const calls: string[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push(url);
    if (calls.length > 1) {
      return Response.json({ ok: true });
    }
    if (where === 'headers') {
      return aborted(init?.signal);
    }
    const body = new ReadableStream({ start: controller => controller.enqueue(new TextEncoder().encode('{"ok":')) });
    return new Response(body, { headers: { 'content-type': 'application/json' } });
  };
  return { calls, fetch };
};

for (const where of ['headers', 'body'] as const) {
  test(`a read whose answer stalls on its ${where} is asked again after the timeout (#836)`, { timeout: 5000 }, async () => {
    const github = stallsOnce(where);
    const client = gh.client(randomUUID(), { request: { fetch: github.fetch } }, { paced: false, timeout: 200 });
    const { data } = await client.request('GET /a');
    expect(data).toEqual({ ok: true });
    expect(github.calls).toEqual(['https://api.github.com/a', 'https://api.github.com/a']);
  });
}

test('a read that stalls every time fails after its second try instead of hanging (#836)', { timeout: 5000 }, async () => {
  const calls: string[] = [];
  const fetch = (url: string, init?: RequestInit) => {
    calls.push(url);
    return aborted(init?.signal);
  };
  const client = gh.client(randomUUID(), { request: { fetch } }, { paced: false, timeout: 200 });
  await expect(client.request('GET /a')).rejects.toThrow();
  expect(calls).toHaveLength(2);
});

test('a stalled write is not sent twice (#836)', { timeout: 5000 }, async () => {
  const calls: string[] = [];
  const fetch = (url: string, init?: RequestInit) => {
    calls.push(url);
    return aborted(init?.signal);
  };
  const client = gh.client(randomUUID(), { request: { fetch } }, { paced: false, timeout: 200 });
  await expect(client.request('POST /a')).rejects.toThrow();
  expect(calls).toHaveLength(1);
});
