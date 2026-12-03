import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';

const repoWith = (config?: string) => {
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-intervals-repo-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git'], { cwd: repo });
  if (config !== undefined) { writeFileSync(path.join(repo, '.twilightfactory.toml'), config); }
  return repo;
};

const isDispatch = ({ method, url }: { method: string; url: string }) =>
  method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches');

// Fixture runs are dated 2000, so only an interval of centuries (1e13 ms) holds them back.
const CENTURIES = 10_000_000_000_000;

test('interval_ms sets how long tf waits after a passing run before testing again', async ({ terminal }) => {
  const requests = await proxyRequests();
  const { term } = await startTf(terminal, { fixture: 'run/go-plain', log: requests.log, cwd: repoWith(`interval_ms = ${CENTURIES}\n`), env: { GH_TOKEN: 'gho_run' } });
  await waitForStatus(term, /🟢/);
  expect(requestLog(requests.log).filter(isDispatch)).toEqual([]);
});
