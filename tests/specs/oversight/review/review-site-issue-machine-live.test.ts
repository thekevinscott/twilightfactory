/**
 * An open issue's state diagram in the review site's tf pane follows the loop's `/api/machines` stream (#3074): when the
 * issue's machine decides a new state, the diagram lights it with no reload. #2701 asked for one stream for the system
 * tab and the diagrams; this holds the diagrams to it.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;
const REPO = 'thekevinscott/twilightfactory';

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const serve = (cwd: string) => {
  const child: ChildProcess = spawn(cli[0], [...cli.slice(1), 'review-server'], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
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

const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

const detail = {
  number: 42,
  title: 'Follow the machine',
  url: `https://github.com/${REPO}/issues/42`,
  state: 'open',
  author: 'thekevinscott',
  labels: ['claim'],
  body: 'Move it.',
  comments: [],
};

const inputs = {
  issue: 'open',
  labels: ['claim'],
  subIssues: { total: 0, open: 0 },
  worktree: true,
  agentState: 'working',
  autoPickup: false,
  blocked: false,
  pullRequestAgentWorking: false,
};

// The loop's read of issue 42's machine when the issue opens: its agent at work.
const machine = { machine: 'issue', number: 42, state: 'AGENT', states: ['WAIT', 'STOP_AGENT', 'CLEANUP', 'CLOSE', 'AGENT'], inputs, entered: [] };

// What the stream sends once the machine decides again: the agent is done, the issue waits on its pull request.
const decided = { machine: 'issue', id: '42', state: 'WAIT', input: { ...inputs, agentState: 'done' } };

/**
 * The diagram opens on the state the loop's read gave. When `/api/machines` then sends the issue's new decision, the
 * diagram's current state and its inputs move to it, without the page reading the machine again on a timer.
 */
test("An open issue's state diagram moves to the state /api/machines sends", async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  const row = { number: 42, title: 'Follow the machine', state: 'open', status: 'WORKING', pullRequests: [] };
  const state = { builtAt: new Date().toISOString(), main: { state: 'STOP' }, issues: [row] };
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  await page.route('**/api/pane*', route => route.fulfill(json({ state, settings: {}, agents: [], live: [] })));
  await page.route('**/api/issue?*', route => route.fulfill(json(detail)));
  await page.route('**/api/machine?*', route => route.fulfill(json(machine)));
  await page.route('**/api/machines', async route => {
    await released;
    await route.fulfill({ status: 200, contentType: 'text/event-stream', body: `data: ${JSON.stringify({ machines: [decided] })}\n\n` });
  });
  await page.goto(new URL('mod/', url).href);
  const pane = page.locator('section.pane[aria-label="tf"] .mod-pane');
  await pane.locator('.issue-row[data-number="42"] .title').click({ timeout: WAIT_MS });
  const diagram = pane.locator('.issue-view section.machine[data-machine="issue"]');
  await diagram.waitFor({ timeout: WAIT_MS });
  expect(await diagram.getAttribute('data-state')).toBe('AGENT');

  release();

  await expect.poll(() => diagram.getAttribute('data-state'), { timeout: WAIT_MS }).toBe('WAIT');
  const current = diagram.locator(':scope > .states [aria-current="true"]');
  expect(await current.getAttribute('data-state')).toBe('WAIT');
  expect(await diagram.locator(':scope > dl.inputs [data-input="agentState"]').textContent()).toBe('done');
}, 60_000);

// The loop's read of issue 42's agent machine when its diagram opens: waiting on its agent.
const agentMachine = {
  machine: 'agent',
  name: 'issue #42',
  state: 'WAIT',
  states: ['CREATE_WORKTREE', 'START_AGENT', 'WAIT', 'DELIVER'],
  inputs: { state: 'working' },
};

// What the stream sends once the agent machine decides again, under the agent's own id: its agent is done.
const agentDecided = { machine: 'agent', id: 'issue #42', state: 'DELIVER', input: { state: 'done' } };

/**
 * The loop reports each agent machine on `/api/machines` under its id, `issue #N` (#3074). An opened agent diagram
 * follows that entry on its own, with no new decision from the issue's machine.
 */
test("An issue's opened agent diagram moves to the state /api/machines sends for its agent", async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  const row = { number: 42, title: 'Follow the machine', state: 'open', status: 'WORKING', pullRequests: [] };
  const state = { builtAt: new Date().toISOString(), main: { state: 'STOP' }, issues: [row] };
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  const withAgent = { ...machine, entered: [{ machine: 'agent', name: 'issue #42', inputs: { state: 'working' } }] };
  await page.route('**/api/pane*', route => route.fulfill(json({ state, settings: {}, agents: [], live: [] })));
  await page.route('**/api/issue?*', route => route.fulfill(json(detail)));
  await page.route('**/api/machine?*', route =>
    route.fulfill(json(new URL(route.request().url()).searchParams.get('kind') === 'agent' ? agentMachine : withAgent)),
  );
  await page.route('**/api/machines', async route => {
    await released;
    await route.fulfill({ status: 200, contentType: 'text/event-stream', body: `data: ${JSON.stringify({ machines: [agentDecided] })}\n\n` });
  });
  await page.goto(new URL('mod/', url).href);
  const pane = page.locator('section.pane[aria-label="tf"] .mod-pane');
  await pane.locator('.issue-row[data-number="42"] .title').click({ timeout: WAIT_MS });
  const agent = pane.locator('.issue-view section.machine[data-machine="agent"]');
  await agent.locator('[data-open-machine="agent"]').click({ timeout: WAIT_MS });
  await expect.poll(() => agent.getAttribute('data-state'), { timeout: WAIT_MS }).toBe('WAIT');

  release();

  await expect.poll(() => agent.getAttribute('data-state'), { timeout: WAIT_MS }).toBe('DELIVER');
  expect(await agent.locator('[data-input="state"]').textContent()).toBe('done');
}, 60_000);
