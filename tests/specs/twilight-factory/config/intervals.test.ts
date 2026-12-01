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

const dispatchedKind = async (terminal, fixture: string, config?: string) => {
  const requests = await proxyRequests();
  await startTf(terminal, { fixture, log: requests.log, cwd: repoWith(config), env: { GH_TOKEN: 'gho_run' } });
  const dispatch = await requests.next(isDispatch);
  return JSON.parse(dispatch.body as string).inputs.kind;
};

// Fixture runs are dated 2000, so only an interval of centuries (1e13 ms) holds them back.
const CENTURIES = 10_000_000_000_000;

test('interval_ms sets how long tf waits after a passing run before testing again', async ({ terminal }) => {
  const requests = await proxyRequests();
  const { term } = await startTf(terminal, { fixture: 'run/go-plain', log: requests.log, cwd: repoWith(`interval_ms = ${CENTURIES}\n`), env: { GH_TOKEN: 'gho_run' } });
  await waitForStatus(term, /🟢\s+[▁▂▃#\d]{12}/);
  expect(requestLog(requests.log).filter(isDispatch)).toEqual([]);
});

test('Without measured_interval_ms a measured run is due a day after the last one', async ({ terminal }) => {
  expect(await dispatchedKind(terminal, 'run/measured-due')).toBe('measured');
});

test('measured_interval_ms sets how often tf forces a measured run', async ({ terminal }) => {
  expect(await dispatchedKind(terminal, 'run/measured-due', `measured_interval_ms = ${CENTURIES}\n`)).toBe('plain');
});
