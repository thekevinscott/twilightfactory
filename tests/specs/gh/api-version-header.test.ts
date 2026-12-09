/**
 * The GitHub API version tf asks for, as GitHub sees it: the header on each request that reaches the test proxy (#2378). GitHub
 * answers a request without it with its default version, whose shapes tf doesn't read.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as gh from 'twilight-gh';
import { expect, test } from 'vitest';

const owner = 'thekevinscott';
const name = 'twilightfactory';

const fixtureFolder = (files: Record<string, string>) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-api-version-'));
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), body);
  }
  return dir;
};

/** A read and a write both carry `x-github-api-version: 2026-03-10`, so every call gets the shapes tf was built against. */
test('Every request tf sends to GitHub names API version 2026-03-10', async () => {
  const session = proxySession(
    fixtureFolder({
      [`api.github.com/repos/${owner}/${name}/issues/1.json`]: JSON.stringify({ number: 1, title: 'One' }),
      [`api.github.com/repos/${owner}/${name}/issues/1/comments.201.json`]: JSON.stringify({ id: 1 }),
    }),
  );
  const github = gh.client('gho_api_version', { request: { fetch: session.fetch } });
  await github.rest.issues.get({ owner, repo: name, issue_number: 1 });
  await gh.commentOnIssue(github, `${owner}/${name}`, 1, 'hi');
  expect(session.requests.map(({ method, headers }) => [method, headers?.['x-github-api-version']])).toEqual([
    ['GET', '2026-03-10'],
    ['POST', '2026-03-10'],
  ]);
});
