/**
 * The system tab draws the system and train machines as state diagrams from their READMEs, with the state each is in
 * now highlighted, and counts the open pull requests and agents in each of their states (#2534). mermaid draws them,
 * as it draws every other machine on the review site, rather than a layout of tf's own (#2713). They sit beside the
 * throughput numbers, off the trains tab, which keeps to the trains (#3238).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';
import { RECORDS_OPERATION, recordsFromDetails } from '../../../pull-request-records.ts';

const WAIT_MS = 20_000;
const REPO = 'thekevinscott/twilightfactory';
// Main's head has a failed run on it already.
const RED_MAIN = fileURLToPath(new URL('../../../fixtures/state/red', import.meta.url));

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const serve = (cwd: string, env: Record<string, string | undefined>) => {
  const child: ChildProcess = spawn(cli[0], [...cli.slice(1), 'review-server'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  onTestFinished(() => {
    child.kill('SIGKILL');
  });
  return new Promise<string>((resolve, reject) => {
    let out = '';
    child.stdout?.on('data', chunk => {
      out += String(chunk);
      if (out.includes('\n')) {
        resolve(out.split('\n')[0] ?? '');
      }
    });
    child.on('exit', code => reject(new Error(`review-server exited ${code} before printing a URL`)));
  });
};

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const head = (cwd: string, number: number) => {
  git(cwd, 'checkout', '-q', '--detach', 'refs/remotes/origin/main');
  writeFileSync(path.join(cwd, `pr-${number}.txt`), `${number}\n`);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', `pull request #${number}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

const trainBranch = (cwd: string, branch: string, heads: string[]) => {
  git(cwd, 'checkout', '-q', '--detach', 'refs/remotes/origin/main');
  for (const sha of heads) {
    git(cwd, 'merge', '-q', '--no-ff', '-m', `Train: ${sha}`, sha);
  }
  const sha = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'update-ref', `refs/remotes/origin/${branch}`, sha);
  return sha;
};

const pull = (number: number, title: string, ref: string, sha: string) => ({
  number,
  node_id: `PR_node${number}`,
  title,
  body: null,
  html_url: `https://github.com/${REPO}/pull/${number}`,
  draft: false,
  user: { login: 'thekevinbot' },
  head: { ref, sha },
  base: { ref: 'main' },
  labels: [],
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  closed_at: null,
  merged_at: null,
  auto_merge: null,
});

const run = (sha: string, status: string, conclusion: string | null) => ({
  total_count: 1,
  workflow_runs: [
    {
      id: Number.parseInt(sha.slice(0, 6), 16),
      status,
      conclusion,
      head_sha: sha,
      display_title: 'Tests',
      html_url: `https://github.com/${REPO}/actions/runs/1`,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:10:00Z',
      run_started_at: '2026-12-01T00:00:00Z',
    },
  ],
});

const write = (dir: string, file: string, body: unknown) => {
  const at = path.join(dir, 'api.github.com', file);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, JSON.stringify(body));
};

// #11 and #12 ride train, whose run is testing; #13 came after it was built; #14 conflicts with main; #16 rides
// train-fix-16 alone, whose run failed.
const fixture = () => {
  const cwd = gitRepo();
  const heads = Object.fromEntries([11, 12, 13, 14, 16].map(number => [number, head(cwd, number)]));
  const train = trainBranch(cwd, 'train', [heads[11] ?? '', heads[12] ?? '']);
  const fix = trainBranch(cwd, 'train-fix-16', [heads[16] ?? '']);
  git(cwd, 'checkout', '-q', 'main');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-system-machines-'));
  cpSync(RED_MAIN, dir, { recursive: true });
  const repo = `repos/${REPO}`;
  const titles: Record<number, string> = { 11: 'First rider', 12: 'Second rider', 13: 'After the build', 14: 'Conflict', 16: 'Break the tests' };
  const pulls = [
    ...Object.entries(titles).map(([number, title]) => pull(Number(number), title, `issue-${number}`, heads[Number(number)] ?? '')),
    pull(20, 'Train', 'train', train),
    pull(21, 'Fix train train-fix-16', 'train-fix-16', fix),
  ];
  write(dir, `${repo}/pulls.json`, pulls);
  const details = Object.fromEntries(
    [...Object.entries(titles), ['20', 'Train'], ['21', 'Fix train train-fix-16']].map(([number, title]) => [
      `pr${number}`,
      {
        number: Number(number),
        title,
        body: number === '20' ? `A train.\n\nRiders:\n- #11 at ${heads[11]}\n- #12 at ${heads[12]}` : '',
        mergeable: number === '14' ? 'CONFLICTING' : 'MERGEABLE',
        closingIssuesReferences: { nodes: [] },
      },
    ]),
  );
  write(dir, 'graphql#PullRequestDetails.json', { data: { repository: details } });
  write(dir, `${RECORDS_OPERATION}.json`, recordsFromDetails(REPO, pulls, details));
  write(dir, `${repo}/actions/workflows/train-tests.yml/runs?head_sha=${train}.json`, run(train, 'in_progress', null));
  write(dir, `${repo}/actions/workflows/train-tests.yml/runs?head_sha=${fix}.json`, run(fix, 'completed', 'failure'));
  // tf already filed a fixer for main's failed run, so the system machine stops instead of filing another (#2464).
  write(dir, `${repo}/commits/aaa/statuses.json`, [{ context: 'tf/red-issue', state: 'failure', description: 'tf filed #30 for run 7' }]);
  return { cwd, dir };
};

const machine = (page: Page, name: string) => page.locator(`#system figure.machine[data-machine="${name}"]`);

// mermaid's drawing of the machine's README flowchart.
const drawing = (page: Page, name: string) => machine(page, name).locator('svg[aria-roledescription="flowchart-v2"]');

const labels = (page: Page, name: string, nodes: string) =>
  drawing(page, name)
    .locator(nodes)
    .evaluateAll(each => each.map(node => (node.textContent ?? '').trim()));

// A state is a node named in capitals, as the READMEs name every state a machine returns.
const STATE = /^[A-Z_]+$/;

const current = (page: Page, name: string) => labels(page, name, 'g.node.current');

const count = (page: Page, kind: string, state: string) => page.locator(`#system .counts [data-kind="${kind}"] [data-state="${state}"] dd`).textContent();

/**
 * Each machine is drawn with every state its README's diagram names, and the one it is in now stands out: main's head
 * already failed its run and tf filed its fixer, so the system machine stops, and the train is testing with nobody waiting long, so it waits.
 * The pull requests are counted by where they stand: on a testing train, on a failed one, or waiting with a reason.
 */
test.skip('The system tab draws the system and train machines with their current states and counts pull requests by state, and the trains tab does not', async () => {
  const { cwd, dir } = fixture();
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(dir, log), GH_TOKEN: 'gho_review' });
  const url = await serve(cwd, env);
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.goto(new URL('/system/', url).href);

  // mermaid loads with the first diagram and draws after the view, so the drawings are waited for.
  await drawing(page, 'system').waitFor({ timeout: WAIT_MS });
  await drawing(page, 'train').waitFor({ timeout: WAIT_MS });
  const states = async (name: string) => (await labels(page, name, 'g.node')).filter(label => STATE.test(label)).sort();
  expect(await states('system')).toEqual(['FIX', 'GO', 'STOP']);
  expect(await states('train')).toEqual(['AUTO_MERGE', 'BUILD', 'NEXT', 'WAIT']);
  // The README's questions are drawn too, as diamonds, with the answers on the arrows out of them.
  expect(await drawing(page, 'train').locator('g.node:has(polygon)').count()).toBeGreaterThan(0);
  expect(await drawing(page, 'train').locator('.edgeLabel', { hasText: 'yes' }).count()).toBeGreaterThan(0);

  await expect.poll(() => current(page, 'system'), { timeout: WAIT_MS }).toEqual(['STOP']);
  expect(await current(page, 'train')).toEqual(['WAIT']);

  expect(await count(page, 'pull requests', 'testing')).toBe('2');
  expect(await count(page, 'pull requests', 'failed')).toBe('1');
  expect(await count(page, 'pull requests', 'waiting for the next train')).toBe('1');
  expect(await count(page, 'pull requests', 'conflicts with main')).toBe('1');
  await page.locator('#system section.card', { hasText: 'throughput' }).waitFor({ timeout: WAIT_MS });

  // The trains tab keeps to its lanes, with no diagrams and no counts (#3238).
  await page.locator('nav.pages').getByRole('link', { name: 'trains', exact: true }).click();
  await expect.poll(() => page.locator('#trains .lane').count(), { timeout: WAIT_MS }).toBeGreaterThan(0);
  expect(await page.locator('#trains figure.machine').count()).toBe(0);
  expect(await page.locator('#trains .counts').count()).toBe(0);
}, 90_000);
