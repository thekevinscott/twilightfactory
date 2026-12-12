/**
 * How long a GitHub call waits behind the loop's paced GraphQL queue, with GitHub answering at once so the time is tf's own (#1378).
 */
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import * as gh from '../../packages/gh/src/index.ts';

// A refresh's GitHub waits (#1378). The loop reads GraphQL about once a second, so whatever waits in line behind its
// queries waits minutes: `/state` passed its 30s deadline, and turning auto-merge back on took four minutes (#1375).
// GitHub answers at once here, so the time is tf's own queueing.
const WAIT_MS = 1000;

const QUEUED = 10;

const answering = () => async () => Response.json({ data: {} });

const query = 'query Q($n: Int!) { node(n: $n) { id } }';
const mutation = 'mutation M($id: ID!) { merge(id: $id) { id } }';

// The paced loop sends about one query a second, so draining its queue would add ~9s per test and check nothing (#3050).
const settle = (queued: Promise<unknown>[]) => {
  for (const pending of queued) {
    pending.catch(() => undefined);
  }
};

const timed = async (send: () => Promise<unknown>) => {
  const started = performance.now();
  await send();
  return Math.round(performance.now() - started);
};

/** A write such as turning auto-merge on must not wait in line behind the loop's reads. One took four minutes before (#1375). */
test.skip(`a write behind ${QUEUED} queued GraphQL queries of the loop answers within ${WAIT_MS}ms`, { timeout: 30_000 }, async () => {
  const token = randomUUID();
  const loop = gh.client(token, { request: { fetch: answering() } });
  const queued = Array.from({ length: QUEUED }, (_, n) => loop.graphql(query, { n }));
  const elapsed = await timed(() => loop.graphql(mutation, { id: 'PR_1' }));
  settle(queued);
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limit can be ratcheted from them.
  console.log(`write behind queued queries in ms: ${elapsed} (budget ${WAIT_MS})`);
  expect(elapsed, "ms for a write behind the loop's queries").toBeLessThanOrEqual(WAIT_MS);
});

/** The `/state` socket uses its own unpaced client on the same token, so it answers within its deadline while the loop is busy (#1375). */
test.skip(`/state's client answers ${QUEUED} GraphQL queries behind ${QUEUED} queued ones of the loop within ${WAIT_MS}ms`, { timeout: 30_000 }, async () => {
  const token = randomUUID();
  const loop = gh.client(token, { request: { fetch: answering() } });
  const socket = gh.client(token, { request: { fetch: answering() } }, { paced: false });
  const queued = Array.from({ length: QUEUED }, (_, n) => loop.graphql(query, { n }));
  const elapsed = await timed(() => Promise.all(Array.from({ length: QUEUED }, (_, n) => socket.graphql(query, { n }))));
  settle(queued);
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limit can be ratcheted from them.
  console.log(`state reads behind queued queries in ms: ${elapsed} (budget ${WAIT_MS})`);
  expect(elapsed, "ms for /state's queries behind the loop's").toBeLessThanOrEqual(WAIT_MS);
});
