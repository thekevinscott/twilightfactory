/**
 * gh turns issues webhook deliveries into issue events, so tf acts on a new label or edit without waiting for the next poll (#1612).
 */
import { createHmac } from 'node:crypto';
import * as gh from '../src/index.js';
import { expect, test } from 'vitest';

const repo = 'thekevinscott/twilightfactory';
const secret = 'shh';

// Every poll finds no issues, so only the webhook fires events.
const fetch = async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });

const setup = () => {
  const events = new gh.GH({ github: gh.client('gho_issue_webhooks', { request: { fetch } }), repo, secret, interval: 60_000 });
  const seen: gh.GitHubEvent[] = [];
  events.on('issues', event => void seen.push(event));
  return { events, seen };
};

const deliver = (events: gh.GH, body: object) => {
  const payload = JSON.stringify(body);
  const signature = `sha256=${createHmac('sha256', secret).update(payload).digest('hex')}`;
  return events.receive({ id: `issues-${Math.random()}`, name: 'issues', payload, signature });
};

const issue = {
  number: 5,
  title: 'An issue',
  body: 'Its body',
  state: 'open',
  labels: [{ name: 'claim' }],
  user: { login: 'thekevinscott' },
  html_url: `https://github.com/${repo}/issues/5`,
  comments: 0,
  created_at: '2026-12-08T10:00:00Z',
  updated_at: '2026-12-08T11:00:00Z',
  closed_at: null,
};
const repository = { full_name: repo, default_branch: 'main' };

/** Each action the issue machine reacts to fires its own event, marked as from the webhook. */
test.skip.each([
  ['opened', 'issues.opened'],
  ['edited', 'issues.edited'],
  ['closed', 'issues.closed'],
  ['reopened', 'issues.reopened'],
  ['labeled', 'issues.labeled'],
  ['unlabeled', 'issues.unlabeled'],
])('An issues webhook delivery %s fires %s', async (action, type) => {
  const { events, seen } = setup();
  await deliver(events, { action, issue, label: { name: 'claim' }, repository });
  await events.stop();
  expect(seen.map(event => [event.type, event.via, (event.data as gh.Issue).number])).toEqual([[type, 'webhook', 5]]);
});

/** GitHub sends actions tf doesn't use, such as assigned. One must not crash the receiver or fire a wrong event. */
test.skip('An issues webhook delivery with an unknown action fires nothing and does not throw', async () => {
  const { events, seen } = setup();
  await expect(deliver(events, { action: 'assigned', issue, assignee: { login: 'thekevinbot' }, repository })).resolves.toBeUndefined();
  await events.stop();
  expect(seen).toEqual([]);
});
