/** Specs for the pull_request opened, edited and closed events, from webhooks and from polls (#71). */
import { expect, test, vi } from 'vitest';
import type * as gh from '../src/index.js';
import { data, delivery, listUrl, longAgo as long_ago, now, type Pull, pull, setup as fake } from './fake-pulls.js';

const setup = () => {
  const github = fake();
  const seen: gh.GitHubEvent[] = [];
  for (const type of ['pull_request.opened', 'pull_request.edited', 'pull_request.closed'] as const) {
    github.hub.on(type, event => void seen.push(event));
  }
  // The first poll, without the open pull requests it fires.
  const start = async () => {
    await github.polls();
    seen.length = 0;
  };
  return { ...github, seen, start };
};

/** A webhook for a new pull request fires opened at once, without waiting for a poll. */
test.skip('an opened webhook fires pull_request.opened', async () => {
  const { hub, seen } = setup();
  const pr = pull(1);
  await hub.receive(await delivery('opened', pr));
  await hub.stop();
  expect(seen).toEqual([{ type: 'pull_request.opened', via: 'webhook', key: '1', data: data(pr) }]);
});

/** A webhook for a changed title, body or base fires edited. */
test.skip('an edited webhook fires pull_request.edited', async () => {
  const { hub, seen } = setup();
  await hub.receive(await delivery('edited', pull(2, { title: 'new' })));
  await hub.stop();
  expect(seen).toMatchObject([{ type: 'pull_request.edited', via: 'webhook', data: { number: 2, title: 'new' } }]);
});

/** The closed event carries whether the pull request merged, since tf acts on the two differently. */
test.skip('a closed webhook says whether the pull request merged', async () => {
  const { hub, seen } = setup();
  const closed = '2026-11-25T10:00:00Z';
  await hub.receive(await delivery('closed', pull(3, { closed_at: closed, merged_at: closed })));
  await hub.receive(await delivery('closed', pull(4, { closed_at: closed })));
  await hub.stop();
  expect(seen).toEqual([
    { type: 'pull_request.closed', via: 'webhook', key: `3:${closed}`, data: { ...data(pull(3)), merged: true } },
    { type: 'pull_request.closed', via: 'webhook', key: `4:${closed}`, data: { ...data(pull(4)), merged: false } },
  ]);
});

/** Actions tf has no use for fire nothing, so they don't wake the machines. */
test.skip('other pull request actions fire nothing', async () => {
  const { hub, seen } = setup();
  await hub.receive(await delivery('synchronize', pull(5)));
  await hub.receive(await delivery('reopened', pull(5)));
  await hub.receive(await delivery('labeled', pull(5)));
  await hub.stop();
  expect(seen).toEqual([]);
});

/** A restarted tf has no memory, so the first poll replays open pull requests as opened. Closed ones are history and fire nothing. */
test.skip('the first poll fires each open pull request as opened, and nothing for closed ones', async () => {
  const { hub, state, seen, requests, polls } = setup();
  state.pulls = [pull(6), pull(7, { closed_at: long_ago, merged_at: long_ago })];
  await polls(2);
  await hub.stop();
  expect(seen).toEqual([{ type: 'pull_request.opened', via: 'poll', key: '6', data: data(pull(6)) }]);
  expect(requests[0]?.url).toBe(listUrl);
});

/** Without a webhook, the poll finds new pull requests by their creation time. */
test.skip('a poll fires pull_request.opened for a pull request created since the last poll', async () => {
  const { hub, state, seen, polls } = setup();
  await polls();
  const pr = pull(8, { created_at: now(), updated_at: now() });
  state.pulls = [pr];
  await vi.waitFor(() => expect(seen).toHaveLength(1));
  await hub.stop();
  expect(seen).toEqual([{ type: 'pull_request.opened', via: 'poll', key: '8', data: data(pr) }]);
});

/** The poll compares each pull request with what it saw last to find an edit. */
test.skip('a poll fires pull_request.edited when the title, body or base changes', async () => {
  const { hub, state, seen, start } = setup();
  state.pulls = [pull(9), pull(10), pull(11)];
  await start();
  state.pulls = [
    pull(9, { title: 'renamed', updated_at: now() }),
    pull(10, { body: 'described', updated_at: now() }),
    pull(11, { base: { ref: 'develop' }, updated_at: now() }),
  ];
  await vi.waitFor(() => expect(seen).toHaveLength(3));
  await hub.stop();
  expect(seen.map(({ type, via, data: payload }) => ({ type, via, number: (payload as { number: number }).number }))).toEqual([
    { type: 'pull_request.edited', via: 'poll', number: 9 },
    { type: 'pull_request.edited', via: 'poll', number: 10 },
    { type: 'pull_request.edited', via: 'poll', number: 11 },
  ]);
});

/** A new comment or commit bumps updated_at, but isn't an edit. */
test.skip('a poll does not call other activity an edit', async () => {
  const { hub, state, seen, polls, start } = setup();
  state.pulls = [pull(12)];
  await start();
  state.pulls = [pull(12, { updated_at: now(), head: { ref: 'branch-12' } })];
  await polls();
  await hub.stop();
  expect(seen).toEqual([]);
});

/** Without a webhook, the poll finds closes and tells merges apart. */
test.skip('a poll fires pull_request.closed and says whether it merged', async () => {
  const { hub, state, seen, start } = setup();
  state.pulls = [pull(13), pull(14)];
  await start();
  const closed = now();
  state.pulls = [pull(13, { closed_at: closed, merged_at: closed, updated_at: closed }), pull(14, { closed_at: closed, updated_at: closed })];
  await vi.waitFor(() => expect(seen).toHaveLength(2));
  await hub.stop();
  expect(seen).toEqual([
    { type: 'pull_request.closed', via: 'poll', key: `13:${closed}`, data: { ...data(pull(13)), merged: true } },
    { type: 'pull_request.closed', via: 'poll', key: `14:${closed}`, data: { ...data(pull(14)), merged: false } },
  ]);
});

/** Old closes would replay on every poll, so they fire nothing. */
test.skip('a poll fires nothing for pull requests closed before the last poll', async () => {
  const { hub, state, seen, polls } = setup();
  await polls();
  state.pulls = [pull(15, { closed_at: long_ago, merged_at: long_ago, updated_at: now() })];
  await polls();
  await hub.stop();
  expect(seen).toEqual([]);
});

const changes: [string, (pr: Pull) => Pull, (pr: Pull) => Pull][] = [
  ['opened', pr => pr, pr => ({ ...pr, created_at: now(), updated_at: now() })],
  ['edited', pr => pr, pr => ({ ...pr, title: 'renamed', updated_at: now() })],
  ['closed', pr => pr, pr => ({ ...pr, closed_at: now(), merged_at: now(), updated_at: now() })],
];

/** When a webhook and a later poll see the same change, tf hears it once. */
test.skip.each(changes)('a %s change seen by webhook and then by poll fires once', async (action, before, after) => {
  const { hub, state, seen, polls, start } = setup();
  const pr = pull(16);
  if (action !== 'opened') {
    state.pulls = [before(pr)];
  }
  await start();
  const changed = after(pr);
  await hub.receive(await delivery(action, changed));
  state.pulls = [changed];
  await polls();
  await hub.stop();
  expect(seen.map(({ type, via }) => ({ type, via }))).toEqual([{ type: `pull_request.${action}`, via: 'webhook' }]);
});

/** When a poll and a later webhook see the same change, tf hears it once. */
test.skip.each(changes)('a %s change seen by poll and then by webhook fires once', async (action, before, after) => {
  const { hub, state, seen, start } = setup();
  const pr = pull(17);
  if (action !== 'opened') {
    state.pulls = [before(pr)];
  }
  await start();
  const changed = after(pr);
  state.pulls = [changed];
  await vi.waitFor(() => expect(seen).toHaveLength(1));
  await hub.receive(await delivery(action, changed));
  await hub.stop();
  expect(seen.map(({ type, via }) => ({ type, via }))).toEqual([{ type: `pull_request.${action}`, via: 'poll' }]);
});
