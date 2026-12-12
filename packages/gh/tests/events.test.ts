/** Specs for GH, the event source that polls GitHub and takes webhooks, with a queue and dedupe, so tf learns of changes as events (#61). */
import { Webhooks } from '@octokit/webhooks';
import { expect, test, vi } from 'vitest';
import type * as gh from '../src/index.js';
import { data, delivery, listUrl, now, pull, secret, setup } from './fake-pulls.js';

const sleep = (ms: number) =>
  new Promise(resolve => {
    setTimeout(resolve, ms);
  });

/** Watching starts with the first listener, so unused event families cost no requests. */
test.skip('nothing is polled until something listens', async () => {
  const { hub, requests } = setup();
  await sleep(30);
  expect(requests).toEqual([]);
  hub.on('pull_request.opened', () => undefined);
  await vi.waitFor(() => expect(requests.length).toBeGreaterThan(0));
  await hub.stop();
  expect(requests[0]?.url).toBe(listUrl);
});

/** A new listener gets current state right away instead of after a full interval. */
test.skip('the first poll runs at once, without waiting an interval', async () => {
  const { hub, requests } = setup({ interval: 3_600_000 });
  // One watcher's type: "pull_request" also covers conflicted, whose watcher polls at once too.
  hub.on('pull_request.opened', () => undefined);
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  await hub.stop();
  expect(requests[0]?.url).toBe(listUrl);
});

/** The bare family name catches every action, for listeners that just need to know something changed. */
test.skip('pull_request hears every pull request change', async () => {
  const { hub } = setup();
  const seen: gh.GitHubEvent[] = [];
  hub.on('pull_request', event => void seen.push(event));
  const closed = '2026-11-25T10:00:00Z';
  await hub.receive(await delivery('opened', pull(1)));
  await hub.receive(await delivery('edited', pull(1, { title: 'new' })));
  await hub.receive(await delivery('closed', pull(1, { closed_at: closed })));
  await hub.stop();
  expect(seen.map(({ type }) => type)).toEqual(['pull_request.opened', 'pull_request.edited', 'pull_request.closed']);
});

/** A listener for one action hears only that action. */
test.skip('pull_request.opened hears only creations', async () => {
  const { hub } = setup();
  const seen: gh.GitHubEvent[] = [];
  hub.on('pull_request.opened', event => void seen.push(event));
  await hub.receive(await delivery('opened', pull(2)));
  await hub.receive(await delivery('edited', pull(2, { title: 'new' })));
  await hub.receive(await delivery('closed', pull(2, { closed_at: now() })));
  await hub.stop();
  expect(seen).toEqual([{ type: 'pull_request.opened', via: 'webhook', key: '2', data: data(pull(2)) }]);
});

/** A webhook triggers a follow-up read only for families someone listens to. */
test.skip('a webhook for a family nobody listens to fetches nothing', async () => {
  const { hub, requests } = setup();
  hub.on('pull_request.opened', () => undefined);
  const payload = JSON.stringify({ ref: 'refs/heads/main', repository: { full_name: 'owner/name', default_branch: 'main' } });
  await hub.receive({ id: 'push-1', name: 'push', payload, signature: await new Webhooks({ secret }).sign(payload) });
  await hub.stop();
  expect(requests).toEqual([]);
});

/** Polling ends when nobody listens, so a stopped watcher costs nothing. */
test.skip('unsubscribing the last listener stops polling', async () => {
  const { hub, requests, polls } = setup();
  const off = hub.on('pull_request', () => undefined);
  await polls();
  off();
  // A poll already under way when the listener leaves still finishes; count from after it.
  await hub.idle();
  const before = requests.length;
  await sleep(30);
  await hub.stop();
  expect(requests.length).toBe(before);
});

/** GitHub may send the same webhook twice. Handlers must not act twice on it. */
test.skip('a redelivered webhook fires once', async () => {
  const { hub } = setup();
  const seen: gh.GitHubEvent[] = [];
  hub.on('pull_request', event => void seen.push(event));
  await hub.receive(await delivery('opened', pull(3), 'd1'));
  await hub.receive(await delivery('opened', pull(3), 'd1'));
  await hub.stop();
  expect(seen).toHaveLength(1);
});

/** Handlers never overlap, so state machines see events in the order they came. */
test.skip('handlers run one at a time in arrival order', async () => {
  const { hub } = setup();
  const log: string[] = [];
  hub.on('pull_request.opened', async event => {
    log.push(`start ${event.key}`);
    await sleep(event.data.number === 8 ? 20 : 0);
    log.push(`end ${event.key}`);
  });
  await hub.receive(await delivery('opened', pull(8)));
  await hub.receive(await delivery('opened', pull(9)));
  await hub.stop();
  expect(log).toEqual(['start 8', 'end 8', 'start 9', 'end 9']);
});

/** Sending the ETag lets GitHub answer 304 for free, which keeps polls off the rate limit. */
test.skip('an unchanged poll sends the etag back', async () => {
  const { hub, state, requests, polls } = setup();
  state.pulls = [pull(10)];
  hub.on('pull_request.opened', () => undefined);
  await polls(2);
  await hub.stop();
  expect(requests[0]?.ifNoneMatch).toBeNull();
  expect(requests[1]?.ifNoneMatch).not.toBeNull();
});

/** Only GitHub can send webhooks, so a forged one is dropped. */
test.skip('a webhook with a bad signature is rejected and fires nothing', async () => {
  const { hub } = setup();
  const seen: gh.GitHubEvent[] = [];
  hub.on('pull_request', event => void seen.push(event));
  const good = await delivery('opened', pull(11));
  await expect(hub.receive({ ...good, signature: 'sha256=00' })).rejects.toThrow();
  await hub.stop();
  expect(seen).toEqual([]);
});

/** One handler throwing must not stop tf hearing later events. */
test.skip('a failing handler is reported and later events still run', async () => {
  const onError = vi.fn();
  const { hub } = setup({ onError });
  const seen: gh.GitHubEvent[] = [];
  hub.on('pull_request.opened', event => void seen.push(event));
  hub.on('pull_request.opened', event => {
    if (event.data.number === 12) {
      throw new Error('boom');
    }
  });
  await hub.receive(await delivery('opened', pull(12)));
  await hub.receive(await delivery('opened', pull(13)));
  await hub.stop();
  expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'boom' }), expect.objectContaining({ key: '12' }));
  expect(seen).toHaveLength(2);
});

/** A repo with no webhook secret still gets events, by poll. */
test.skip('without a secret it still polls', async () => {
  const { hub, state, polls } = setup({ secret: undefined });
  const seen: gh.GitHubEvent[] = [];
  hub.on('pull_request.opened', event => void seen.push(event));
  await polls();
  state.pulls = [pull(15, { created_at: now(), updated_at: now() })];
  await vi.waitFor(() => expect(seen).toHaveLength(1));
  await hub.stop();
  expect(seen[0]).toMatchObject({ key: '15', via: 'poll' });
});

/** Webhooks can't be checked without a secret, so none are taken. */
test.skip('without a secret it refuses webhooks', async () => {
  const { hub } = setup({ secret: undefined });
  const seen: gh.GitHubEvent[] = [];
  hub.on('pull_request', event => void seen.push(event));
  await expect(hub.receive(await delivery('opened', pull(16)))).rejects.toThrow('needs a webhook secret');
  await hub.stop();
  expect(seen).toEqual([]);
});
