import { expect, test } from 'vitest';
import { offPath, plainReads } from '../../request-paths.ts';

const api = 'https://api.github.com';
const repo = `${api}/repos/thekevinscott/twilightfactory`;
const get = (url: string) => ({ method: 'GET', url, authorization: null, body: '' });
const query = (name: string) => ({
  method: 'POST',
  url: `${api}/graphql`,
  authorization: null,
  body: JSON.stringify({ query: `query ${name} { viewer { login } }` }),
});

// #1396: the allowlist holds only the plain reads the audit found (#1387-#1394), each with the issues that remove it.
test('Each listed plain read names the audit issues whose call sites make it', () => {
  const audit = [1387, 1388, 1389, 1390, 1391, 1392, 1393, 1394];
  const entries = Object.entries(plainReads);
  expect(entries.length).toBeGreaterThan(0);
  for (const [, issues] of entries) {
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.every(issue => audit.includes(issue))).toBe(true);
  }
});

test('A plain read at an audited call site passes', () => {
  expect(offPath(get(`${repo}/pulls/7`), { 'x-tf-path': 'read' })).toBeUndefined();
  expect(offPath(query('PullRequestDetails'), { 'x-tf-path': 'read' })).toBeUndefined();
});

test("A plain read that only gh's polls make is refused", () => {
  expect(offPath(get(`${repo}/git/ref/heads/main`), { 'x-tf-path': 'read' })).toBeDefined();
  expect(offPath(query('WaitsOn'), { 'x-tf-path': 'read' })).toBeDefined();
  expect(offPath(query('Changed'), { 'x-tf-path': 'read' })).toBeDefined();
});

test('A GitHub request with no x-tf-path is refused', () => {
  expect(offPath(get(`${repo}/pulls`), { 'user-agent': 'octokit-rest.js/22.0.0' })).toBeDefined();
});

test("The gh CLI's event commands pass as gh's event path", () => {
  const cli = { 'user-agent': 'GitHub CLI 2.83.0' };
  expect(offPath({ method: 'POST', url: `${api}/event_subscriptions`, authorization: null, body: '{}' }, cli)).toBeUndefined();
  expect(offPath(get(`${api}/event_subscriptions/sub_1/events`), cli)).toBeUndefined();
});

// #1431: GitHub takes a workflow's id or its file name, and tf reads tests.yml's runs by file name.
test('A plain read of a workflow by file name matches the listed runs route', () => {
  expect(offPath(get(`${api}/repos/o/r/actions/workflows/tests.yml/runs`), { 'x-tf-path': 'read' })).toBeUndefined();
});
