/** Specs for gh's one issue-to-pull-request map, which pull_request events keep fresh (#1389). */
import { expect, test } from 'vitest';
import * as gh from '../src/index.js';
import { delivery, pull, repo, secret } from './fake-pulls.js';

interface Node {
  number: number;
  url: string;
  headRefName: string;
  headRefOid: string;
  merged: boolean;
  closed: boolean;
  isDraft: boolean;
  closingIssuesReferences: { nodes: { number: number }[] };
}

const node = (number: number, closes: number[], extra: Partial<Node> = {}): Node => ({
  number,
  url: `https://github.com/${repo}/pull/${number}`,
  headRefName: `branch-${number}`,
  headRefOid: `sha-${number}`,
  merged: false,
  closed: false,
  isDraft: false,
  closingIssuesReferences: { nodes: closes.map(issue => ({ number: issue })) },
  ...extra,
});

let fakes = 0;

// Answers every GraphQL query with `state.nodes` under each pull request connection it asks for, and REST with none.
const fake = () => {
  const state = { nodes: [] as Node[] };
  let queries = 0;
  const fetch = async (url: string, init: RequestInit) => {
    if (!url.endsWith('/graphql')) {
      return Response.json([]);
    }
    queries += 1;
    const { query } = JSON.parse(String(init.body)) as { query: string };
    const aliases = [...query.matchAll(/(?<alias>\w+):\s*pullRequests\(/g)].map(match => match.groups?.alias ?? '');
    const connections = Object.fromEntries(aliases.map(alias => [alias, { nodes: state.nodes }]));
    return Response.json({ data: { repository: connections } });
  };
  fakes += 1;
  const github = gh.client(`token-map-${fakes}`, { request: { fetch: fetch as unknown as typeof globalThis.fetch } });
  const events = new gh.GH({ github, repo, secret, interval: 60_000 });
  return { github, events, state, queries: () => queries };
};

/** tf used to run a GraphQL lookup per item on every tick. Now the map reads GitHub once and again only after a pull request event (#1389). */
test.skip('The issue-to-PR map reads GitHub once, however often it is asked, until a pull request event', async () => {
  expect(gh).toHaveProperty('issuePullRequestMap');
  const { github, events, state, queries } = fake();
  state.nodes = [node(7, [4]), node(9, [4, 5]), node(3, [4], { closed: true }), node(2, [4], { merged: true, closed: true })];
  const map = gh.issuePullRequestMap(events, github, repo);
  await events.idle();

  expect((await map.pullRequests(4)).map(({ number }) => number)).toEqual([9, 7, 2]);
  expect((await map.pullRequests(4, { closed: true })).map(({ number }) => number)).toEqual([9, 7, 3, 2]);
  expect(await map.pullRequests(6)).toEqual([]);
  expect(await map.closes(9)).toEqual([4, 5]);
  expect(await map.closes(1)).toEqual([]);
  expect(queries()).toBe(1);

  state.nodes = [node(7, [6])];
  await events.receive(await delivery('edited', pull(7, { body: 'Fixes #6' })));
  await events.idle();
  expect(await map.closes(7)).toEqual([6]);
  expect((await map.pullRequests(6)).map(({ number }) => number)).toEqual([7]);
  expect(queries()).toBe(2);

  map.stop();
  await events.stop();
});
