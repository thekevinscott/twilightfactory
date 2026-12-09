/** Reads that reach tf's loop before it has read GitHub once (#1667). */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, test } from 'vitest';
import { askLoop, serveActiveSession } from '../../../../packages/twilight-factory/src/active-session.ts';

const servers: { close: () => void }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
  }
});

/** The socket listens before the loop's first read, and a state built then failed with "not held", so `tf state` right after start said it could not read GitHub (#1667). State and issue reads now wait for the first read. */
test("a state read that arrives before the loop's first read waits for it", async () => {
  process.env.XDG_RUNTIME_DIR = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  const repo = 'thekevinscott/state-before-first-read';
  let read = false;
  const ready = sleep(500).then(() => {
    read = true;
  });
  const state = async () => {
    if (!read) {
      throw new Error('not held: GET /repos/x/actions/workflows/tests.yml/runs');
    }
    return { build: 1 };
  };
  const issue = async (number: number) => {
    if (!read) {
      throw new Error('not held: GET /repos/x/issues');
    }
    return { number };
  };
  servers.push(serveActiveSession(repo, { state, status: async () => [], issue, ready }));
  const [stateAnswer, issueAnswer] = await Promise.all([askLoop(repo, 'GET', '/state'), askLoop(repo, 'GET', '/issue?number=90')]);
  expect(stateAnswer).toMatchObject({ status: 200, body: { build: 1 } });
  expect(issueAnswer).toEqual({ status: 200, body: { number: 90 } });
});
