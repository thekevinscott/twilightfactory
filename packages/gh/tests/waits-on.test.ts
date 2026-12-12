/** Specs for waitsOn, which counts the open sibling sub-issues one sub-issue waits on, so tf can hold it until they close (#1133). */
import { expect, test } from 'vitest';
import * as gh from '../src/index.js';

interface Request {
  url: string;
  body: { query: string; variables: unknown };
}

const fake = (answer: unknown) => {
  const requests: Request[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    requests.push({ url, body: JSON.parse(init.body as string) });
    return new Response(JSON.stringify({ data: { repository: { issue: answer } } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { github: gh.client('token', { request: { fetch } }), requests };
};

const node = (number: number, state = 'OPEN') => ({ number, state });
const issue = (body: string, blockedBy: number[], siblings: { number: number; state: string }[] | null) => ({
  body,
  blockedBy: { nodes: blockedBy.map(number => ({ number })) },
  parent: siblings === null ? null : { subIssues: { nodes: siblings } },
});

/** GitHub's blocked-by links are one way a sub-issue names what it waits on. */
test.skip('waitsOn counts the open siblings a sub-issue is blocked by', async () => {
  const { github, requests } = fake(issue('', [2, 3, 4, 50], [node(1), node(2), node(3, 'CLOSED'), node(4), node(5)]));
  expect(await gh.waitsOn(github, 'owner/name', 1)).toBe(2);
  expect(requests).toHaveLength(1);
  expect(requests[0]!.body.variables).toEqual({ owner: 'owner', repo: 'name', number: 1 });
});

/** A sub-issue can also name what it depends on in its body, and that counts the same. */
test.skip("waitsOn counts the open siblings a sub-issue's body says it depends on", async () => {
  const body = 'Depends on #2 and #3.\n\ndepends on #4, #5\n\nSee #6.';
  const { github } = fake(issue(body, [], [node(1), node(2), node(3), node(4, 'CLOSED'), node(5), node(6), node(70)]));
  expect(await gh.waitsOn(github, 'owner/name', 1)).toBe(3);
});

/** A sibling named both ways counts once, so the count isn't inflated. */
test.skip('waitsOn counts a sibling once when both the relation and the body name it', async () => {
  const { github } = fake(issue('Depends on #2', [2], [node(1), node(2)]));
  expect(await gh.waitsOn(github, 'owner/name', 1)).toBe(1);
});

/** Only siblings count. An issue outside the epic is not part of its order. */
test.skip("waitsOn ignores dependencies outside the sub-issue's epic", async () => {
  const { github } = fake(issue('Depends on #9', [8], [node(1), node(2)]));
  expect(await gh.waitsOn(github, 'owner/name', 1)).toBe(0);
});

/** An issue with no epic has no siblings to wait on. */
test.skip('waitsOn is 0 for an issue with no parent', async () => {
  const { github } = fake(issue('Depends on #2', [2], null));
  expect(await gh.waitsOn(github, 'owner/name', 1)).toBe(0);
});
