import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, vi } from 'vitest';
import { test } from 'curtaincall/vitest';

const REPO = 'api.github.com/repos/thekevinscott/twilightfactory';
const MINUTE = 60 * 1000;

// go-plain with one plain run on aaa, started `minutesAgo`, and main's head at bbb, one commit past it.
const fixtureWith = (minutesAgo: number, status = 'completed') => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-tests-due-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/run/go-plain', import.meta.url)), dir, { recursive: true });
  const createdAt = new Date(Date.now() - minutesAgo * MINUTE).toISOString();
  const run = {
    id: 8,
    status,
    conclusion: status === 'completed' ? 'success' : null,
    created_at: createdAt,
    run_started_at: createdAt,
    updated_at: createdAt,
    head_sha: 'aaa',
    display_title: 'Tests (plain)',
    html_url: 'https://github.com/thekevinscott/twilightfactory/actions/runs/8',
  };
  writeFileSync(path.join(dir, REPO, 'actions/workflows/tests.yml/runs.json'), JSON.stringify({ total_count: 1, workflow_runs: [run] }));
  mkdirSync(path.join(dir, REPO, 'compare'));
  writeFileSync(path.join(dir, REPO, 'compare/aaa...bbb.json'), JSON.stringify({ ahead_by: 1, status: 'ahead' }));
  return dir;
};

const repoWith = (config: string) => {
  const repo = gitRepo();
  writeFileSync(path.join(repo, '.twilightfactory.toml'), config);
  return repo;
};

const isDispatch = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches');
const isRuns = ({ url }: { url: string }) => url.includes('/actions/workflows/tests.yml/runs');

// The dispatches tf sent over `refreshes` refreshes of main's state.
const dispatchesOver = async (log: string, refreshes: number) => {
  const before = requestLog(log).filter(isRuns).length;
  await vi.waitFor(
    () => {
      if (requestLog(log).filter(isRuns).length < before + refreshes) {
        throw new Error('too few refreshes');
      }
    },
    { timeout: 10_000 },
  );
  return requestLog(log).filter(isDispatch);
};

const ZERO = 'tests_due = \'"$TF_TESTS_DUE" 0m\'\n';

test('With no tests_due set, a run 30 minutes old is not due', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, { fixture: fixtureWith(30), log: requests.log, env: { GH_TOKEN: 'gho_due_30', TF_REFRESH_MS: '200', TF_WATCH_MS: '200' } });
  expect(await dispatchesOver(requests.log, 5)).toEqual([]);
}, 30_000);

test('With no tests_due set, a run 61 minutes old is due', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, { fixture: fixtureWith(61), log: requests.log, env: { GH_TOKEN: 'gho_due_61', TF_REFRESH_MS: '200', TF_WATCH_MS: '200' } });
  expect(await dispatchesOver(requests.log, 2)).not.toEqual([]);
});

test('With the tests_due script at 0m, new commits are due a minute after the last run', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: fixtureWith(1),
    log: requests.log,
    cwd: repoWith(ZERO),
    env: { GH_TOKEN: 'gho_due_zero', TF_REFRESH_MS: '200', TF_WATCH_MS: '200' },
  });
  expect(await dispatchesOver(requests.log, 2)).not.toEqual([]);
});

test('With the tests_due script at 0m, nothing is due while a run is in progress', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: fixtureWith(1, 'in_progress'),
    log: requests.log,
    cwd: repoWith(ZERO),
    env: { GH_TOKEN: 'gho_due_running', TF_REFRESH_MS: '200', TF_WATCH_MS: '200' },
  });
  expect(await dispatchesOver(requests.log, 5)).toEqual([]);
}, 30_000);
