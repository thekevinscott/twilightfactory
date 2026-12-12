/**
 * An issue opened in the review site's tf pane shows its own state diagram (#2535): the issue machine's states with the
 * current one marked, the inputs that decided it, and the machines it entered, its agent and its pull request. Part of
 * the epic for a live view of tf's whole system as state diagrams.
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

// Issue 42, claimed, with its agent at work and pull request #43 open from its branch.
const detail = {
  number: 42,
  title: 'Show the machine',
  url: `https://github.com/${REPO}/issues/42`,
  state: 'open',
  author: 'thekevinscott',
  labels: ['claim'],
  body: 'Draw it.',
  comments: [],
  pullRequest: {
    number: 43,
    title: 'Show the machine',
    url: `https://github.com/${REPO}/pull/43`,
    body: '',
    comments: [],
    diff: [],
    additions: 1,
    deletions: 0,
  },
};

// The loop's read of issue 42's machine: its state, every state it could take, its inputs, and the agent it entered.
const machine = {
  machine: 'issue',
  number: 42,
  state: 'AGENT',
  states: ['WAIT', 'STOP_AGENT', 'CLEANUP', 'CLOSE', 'AGENT'],
  inputs: {
    issue: 'open',
    labels: ['claim'],
    subIssues: { total: 0, open: 0 },
    worktree: true,
    agentState: 'working',
    autoPickup: false,
    blocked: false,
    pullRequestAgentWorking: false,
  },
  entered: [{ machine: 'agent', name: 'issue #42', inputs: { state: 'working' } }],
};

const opened = async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  const row = { number: 42, title: 'Show the machine', state: 'open', status: 'WORKING', pullRequests: [43] };
  const state = { builtAt: new Date().toISOString(), main: { state: 'STOP' }, issues: [row] };
  await page.route('**/api/pane*', route => route.fulfill(json({ state, settings: {}, agents: [], live: [] })));
  await page.route('**/api/issue?*', route => route.fulfill(json(detail)));
  await page.route('**/api/machine?*', route => route.fulfill(json(machine)));
  await page.goto(new URL('mod/', url).href);
  const pane = page.locator('section.pane[aria-label="tf"] .mod-pane');
  await pane.locator('.issue-row[data-number="42"] .title').click({ timeout: WAIT_MS });
  const diagram = pane.locator('.issue-view section.machine[data-machine="issue"]');
  await diagram.waitFor({ timeout: WAIT_MS });
  return diagram;
};

/**
 * Clicking an issue opens its machine: every state drawn, the one it is in marked current, each input with its value,
 * and the agent and pull request it entered as machines of their own.
 */
test.skip('An opened issue shows its machine with the current state marked, its inputs and the machines it entered', async () => {
  const diagram = await opened();

  expect(await diagram.locator(':scope > .states [data-state]').allTextContents()).toEqual(['WAIT', 'STOP_AGENT', 'CLEANUP', 'CLOSE', 'AGENT']);
  const current = diagram.locator(':scope > .states [aria-current="true"]');
  expect(await current.count()).toBe(1);
  expect(await current.getAttribute('data-state')).toBe('AGENT');

  const input = (name: string) => diagram.locator(`:scope > dl.inputs [data-input="${name}"]`).textContent();
  expect(await input('labels')).toBe('claim');
  expect(await input('agentState')).toBe('working');
  expect(await input('blocked')).toBe('no');

  const agent = diagram.locator('section.machine[data-machine="agent"]');
  expect(await agent.locator('h3').textContent()).toContain('issue #42');
  expect(await agent.locator('[data-input="state"]').textContent()).toBe('working');

  const pull = diagram.locator('section.machine[data-machine="pull-request"]');
  expect(await pull.getByRole('link', { name: '#43' }).getAttribute('href')).toBe(`https://github.com/${REPO}/pull/43`);
}, 60_000);
