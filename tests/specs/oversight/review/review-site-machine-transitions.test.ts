/**
 * An issue opened in the review site's tf pane lists the recent transitions of its machines as the loop's
 * `/api/machines` stream reports them: the state each left, the state it entered and when (#2537). The page keeps
 * them itself, from the stream, so a change can be followed after the fact. Part of the epic for a live view of tf's
 * whole system as state diagrams.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;
const STREAM_RETRY_MS = 300;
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
  body: 'Follow it.',
  comments: [],
  pullRequest: null,
};

const machine = {
  machine: 'issue',
  number: 42,
  state: 'AGENT',
  states: ['WAIT', 'STOP_AGENT', 'CLEANUP', 'CLOSE', 'AGENT'],
  inputs: { issue: 'open', labels: ['claim'] },
  entered: [{ machine: 'agent', name: 'issue #42', inputs: { state: 'working' } }],
};

// What the loop's stream sends on each connection: issue 42 waits and its agent makes its worktree, then the issue
// enters its agent and the agent starts.
const passes = [
  [
    { machine: 'issue', id: '42', state: 'WAIT', input: {} },
    { machine: 'agent', id: 'issue #42', state: 'CREATE_WORKTREE', input: {} },
    { machine: 'issue', id: '7', state: 'WAIT', input: {} },
  ],
  [
    { machine: 'issue', id: '42', state: 'AGENT', input: {} },
    { machine: 'agent', id: 'issue #42', state: 'START_AGENT', input: {} },
    { machine: 'issue', id: '7', state: 'CLOSE', input: {} },
  ],
];

const transition = (from: string, to: string) => `li[data-from="${from}"][data-to="${to}"]`;

const opened = async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  const row = { number: 42, title: 'Follow the machine', state: 'open', status: 'WORKING', pullRequests: [] };
  const state = { builtAt: new Date().toISOString(), main: { state: 'STOP' }, issues: [row] };
  await page.route('**/api/pane*', route => route.fulfill(json({ state, settings: {}, agents: [], live: [] })));
  await page.route('**/api/issue?*', route => route.fulfill(json(detail)));
  await page.route('**/api/machine?*', route => route.fulfill(json(machine)));
  // Each connection ends after one event and the page reconnects within its retry, so the second pass follows the first.
  let connections = 0;
  await page.route('**/api/machines', route => {
    const machines = passes[Math.min(connections, passes.length - 1)];
    connections += 1;
    route.fulfill({ status: 200, contentType: 'text/event-stream', body: `retry: ${STREAM_RETRY_MS}\ndata: ${JSON.stringify({ machines })}\n\n` });
  });
  const before = Date.now();
  await page.goto(new URL('mod/', url).href);
  const pane = page.locator('section.pane[aria-label="tf"] .mod-pane');
  await pane.locator('.issue-row[data-number="42"] .title').click({ timeout: WAIT_MS });
  const diagram = pane.locator('.issue-view section.machine[data-machine="issue"]');
  await diagram.waitFor({ timeout: WAIT_MS });
  return { diagram, before };
};

/**
 * The issue's machine lists the transition the stream reported, from the state it left to the one it entered, with
 * the time the page saw it; its agent's machine lists its own, and another issue's transition shows in neither.
 */
test.skip("An opened issue lists its machines' recent transitions from the loop's stream", async () => {
  const { diagram, before } = await opened();

  const transitions = diagram.locator(':scope > ol.transitions > li');
  const entered = transitions.and(diagram.locator(transition('WAIT', 'AGENT')));
  await entered.waitFor({ timeout: WAIT_MS });
  expect(await transitions.count()).toBe(1);
  const at = Date.parse((await entered.locator('time').getAttribute('datetime')) ?? '');
  expect(at).toBeGreaterThanOrEqual(before);
  expect(at).toBeLessThanOrEqual(Date.now());

  const agent = diagram.locator('section.machine[data-machine="agent"] > ol.transitions > li');
  expect(await agent.count()).toBe(1);
  expect(await agent.and(diagram.locator(transition('CREATE_WORKTREE', 'START_AGENT'))).count()).toBe(1);
}, 60_000);
