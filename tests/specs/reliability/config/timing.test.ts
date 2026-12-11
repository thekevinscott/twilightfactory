/**
 * The config keys that set tf's timing, and the env var that overrides them. Both intervals default to a minute, past the test
 * timeout, so only the configured interval can pass.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'curtaincall/vitest';

const repoWith = (config: string) => {
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-timing-repo-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git'], { cwd: repo });
  writeFileSync(path.join(repo, '.twilightfactory.toml'), config);
  return repo;
};

const isAutoMerge = ({ method, url, body }: { method: string; url: string; body: string }) =>
  method === 'POST' && url.endsWith('/graphql') && body.includes('enablePullRequestAutoMerge');

/** With `poll_ms = 50`, tf polls pull requests fast enough to turn on auto-merge within the test. */
test('poll_ms sets how often tf polls pull requests', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, { fixture: 'auto-merge/opened', log: requests.log, cwd: repoWith('poll_ms = 50\n'), env: { GH_TOKEN: 'gho_auto_merge' } });
  await requests.next(isAutoMerge);
});

/**
 * Main's inputs come from a GH polled at the watch interval (#1390), so a refresh shows as the GO tick's reads of the head's
 * statuses, one per tick. Ten of them means the 200ms setting took.
 */
test('refresh_ms sets how often tf refreshes its status', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, { fixture: 'state/tests-due', log: requests.log, cwd: repoWith('refresh_ms = 200\n'), env: { GH_TOKEN: 'gho_footer' } });
  let marks = 0;
  await requests.next(({ method, url }) => {
    if (method === 'GET' && url.includes('/commits/bbb/statuses')) {
      marks += 1;
    }
    return marks === 10;
  });
});

/** The env var wins over the file, so a spec or a one-off run can speed tf up without editing config. */
test('TF_POLL_MS overrides poll_ms', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: 'auto-merge/opened',
    log: requests.log,
    cwd: repoWith('poll_ms = 600000\n'),
    env: { GH_TOKEN: 'gho_auto_merge', TF_POLL_MS: '50' },
  });
  await requests.next(isAutoMerge);
});
