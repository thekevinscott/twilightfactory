/**
 * What a gh client with a timeout does when GitHub stalls an answer, seen from the test proxy, which holds the answer back
 * (#836, #2378). `tf state` and the commands that read once use such a client, and their caller gives up after a while.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as gh from 'twilight-gh';
import { expect, test } from 'vitest';

const owner = 'thekevinscott';
const name = 'twilightfactory';
const api = `api.github.com/repos/${owner}/${name}`;
const STALL_MS = 1000;
const HELD_MS = '4000';

const fixtureFolder = (files: Record<string, string>) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-stall-'));
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), body);
  }
  return dir;
};

const connect = (dir: string, token: string) => {
  const session = proxySession(dir);
  return { session, github: gh.client(token, { request: { fetch: session.fetch } }, { paced: false, timeout: STALL_MS }) };
};

/** The first answer stalls past the timeout and the second comes at once, so the read succeeds on its second try. */
test('A read GitHub stalls is asked once more, and the second answer is used', async () => {
  const { session, github } = connect(
    fixtureFolder({
      [`${api}/issues/1@1.json`]: JSON.stringify({ number: 1, title: 'stalled' }),
      [`${api}/issues/1@1.delay.json`]: HELD_MS,
      [`${api}/issues/1@2.json`]: JSON.stringify({ number: 1, title: 'answered' }),
    }),
    'gho_stall_read',
  );
  const { data } = await github.rest.issues.get({ owner, repo: name, issue_number: 1 });
  expect(data.title).toBe('answered');
  expect(session.requests.map(({ method, url }) => `${method} ${url}`)).toEqual([`GET https://${api}/issues/1`, `GET https://${api}/issues/1`]);
}, 20_000);

/** A write might have landed before the stall, so sending it again could comment twice: it fails after one try. */
test('A write GitHub stalls fails without being sent again', async () => {
  const { session, github } = connect(
    fixtureFolder({
      [`${api}/issues/1/comments.201.json`]: JSON.stringify({ id: 1 }),
      [`${api}/issues/1/comments.201.delay.json`]: HELD_MS,
    }),
    'gho_stall_write',
  );
  await expect(gh.commentOnIssue(github, `${owner}/${name}`, 1, 'hi')).rejects.toThrow();
  expect(session.requests.map(({ method }) => method)).toEqual(['POST']);
}, 20_000);
