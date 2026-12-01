import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

// The fixture's open issues: #50 plain; #51 icebox; #52 depends on #50; #53 labelled later; epic #60 with sub-issues #61 then #62.
// Its last run is in progress, so tf dispatches no run and starts no red fixer. The fake model sleeps on every turn, so each agent keeps its slot.
const ISSUES = [50, 51, 52, 53, 60, 61, 62];

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const repoWith = (config?: string) => {
  const repo = mkdtempSync(path.join(tmpdir(), 'tf-auto-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  if (config !== undefined) { writeFileSync(path.join(repo, '.twilightfactory.toml'), config); }
  mkdirSync(path.join(repo, 'src'));
  return repo;
};

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/auto-mode/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const isModel = ({ url }: { url: string }) => url.startsWith('https://llm.fixture/');
const isRuns = ({ method, url }: { method: string; url: string }) => method === 'GET' && url.includes('/actions/workflows/tests.yml/runs');
const mentions = (body: unknown, issue: number) => new RegExp(`(#|issues/)${issue}\\b`).test(String(body));

const start = async (terminal, repo: string) => {
  const requests = await proxyRequests();
  const { term } = startTf(terminal, {
    fixture: 'auto-mode/issues',
    log: requests.log,
    cwd: path.join(repo, 'src'),
    env: { GH_TOKEN: 'gho_auto', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200', XDG_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), 'tf-config-')) },
    cols: 160,
    rows: 40,
  });
  await waitForStatus(term, /🟡\s+tests running \(plain\)/);
  return { term, requests };
};

// Waits out a few refreshes, so every agent tf was going to start has asked the model.
const settle = async (requests: Awaited<ReturnType<typeof proxyRequests>>) => {
  const refreshes = requestLog(requests.log).filter(isRuns).length;
  await requests.next(() => requestLog(requests.log).filter(isRuns).length > refreshes + 5);
};

const started = (requests: Awaited<ReturnType<typeof proxyRequests>>) => {
  const bodies = requestLog(requests.log).filter(isModel).map(request => request.body);
  return ISSUES.filter(issue => bodies.some(body => mentions(body, issue)));
};

test('Auto mode is off by default', async ({ terminal }) => {
  const { requests } = await start(terminal, repoWith());
  await settle(requests);
  expect(requestLog(requests.log).filter(isModel)).toEqual([]);
});

test('Auto mode starts one agent per ready issue, skipping icebox, waiting dependents and later sub-issues', async ({ terminal }) => {
  const { requests } = await start(terminal, repoWith('[agents]\nauto = true\nmax = 10\n'));
  await requests.next(isModel);
  await settle(requests);
  expect(started(requests)).toEqual([50, 53, 61]);
}, 30_000);

test('skip_labels replaces the default icebox label', async ({ terminal }) => {
  const { requests } = await start(terminal, repoWith('[agents]\nauto = true\nmax = 10\nskip_labels = ["later"]\n'));
  await requests.next(isModel);
  await settle(requests);
  expect(started(requests)).toEqual([50, 51, 61]);
}, 30_000);

test('Auto mode runs no more agents at once than the cap', async ({ terminal }) => {
  const { requests } = await start(terminal, repoWith('[agents]\nauto = true\nmax = 1\n'));
  await requests.next(isModel);
  await settle(requests);
  expect(started(requests)).toHaveLength(1);
}, 30_000);

test('The status menu turns auto mode on and saves it to the config file', async ({ terminal }) => {
  const repo = repoWith();
  const { term, requests } = await start(terminal, repo);
  for (let i = 0; i < ISSUES.length + 1; i += 1) { term.keyUp(); }
  term.keyEnter();
  await expectTerminal(term.getByText('auto mode: off')).toBeVisible();
  term.keyDown();
  term.keyDown();
  term.keyEnter();
  await expectTerminal(term.getByText('tf: auto mode on')).toBeVisible();
  await requests.next(isModel);
  expect(readFileSync(path.join(repo, '.twilightfactory.toml'), 'utf8')).toMatch(/\[agents\]\s*\nauto = true/);
}, 30_000);

test('A wrong type in [agents] shows an error naming the key', async ({ terminal }) => {
  const requests = await proxyRequests();
  const { term } = startTf(terminal, {
    fixture: 'auto-mode/issues',
    log: requests.log,
    cwd: path.join(repoWith('[agents]\nauto = "yes"\n'), 'src'),
    env: { GH_TOKEN: 'gho_auto' },
    cols: 160,
  });
  await waitForStatus(term, /🔴\s+error: \.twilightfactory\.toml: agents\.auto/);
});
