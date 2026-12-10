/**
 * The review site draws each machine as the flowchart in its README, with the state it is in lit (#2705). An opened issue
 * shows its own machine that way, and a click on its pull request or its agent opens that machine's flowchart, state
 * and inputs the same way. Finishes #2535, which drew the issue's states as a row of names. Part of the epic for a live
 * view of tf's whole system as state diagrams.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Locator, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';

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

// Cut-down flowcharts in the READMEs' shape: decisions, and states named by their nodes, the issue's agent as a subroutine.
const issueDiagram = [
  'flowchart TD',
  '    T[Tick] --> C{Issue closed?}',
  '    C -- yes --> CU[CLEANUP]',
  '    C -- no --> IB{Labeled claim?}',
  '    IB -- no --> WT[WAIT]',
  '    IB -- yes --> AG[[agent.md: issue]]',
].join('\n');

const pullRequestDiagram = [
  'flowchart TD',
  '    T[Tick] --> NC{New comments?}',
  '    NC -- yes --> AG[[agent.md: pull request]]',
  '    NC -- no --> WT[WAIT]',
].join('\n');

const agentDiagram = ['flowchart TD', '    E[Enter] --> AC{state is complete?}', '    AC -- no --> SA[START_AGENT]', '    AC -- yes --> D[DELIVER]'].join('\n');

const machines: Record<string, object> = {
  issue: {
    machine: 'issue',
    number: 42,
    state: 'AGENT',
    states: ['WAIT', 'STOP_AGENT', 'CLEANUP', 'CLOSE', 'AGENT'],
    diagram: issueDiagram,
    inputs: { issue: 'open', labels: ['claim'] },
    entered: [{ machine: 'agent', name: 'issue #42', inputs: { state: 'complete' } }],
  },
  'pull-request': {
    machine: 'pull-request',
    number: 43,
    state: 'WAIT',
    states: ['WAIT', 'AGENT'],
    diagram: pullRequestDiagram,
    inputs: { newComments: false, conflicted: false },
  },
  agent: {
    machine: 'agent',
    name: 'issue #42',
    state: 'DELIVER',
    states: ['START_AGENT', 'DELIVER'],
    diagram: agentDiagram,
    inputs: { hasCommits: true, delivered: false },
  },
};

const opened = async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  const asked: string[] = [];
  const row = { number: 42, title: 'Show the machine', state: 'open', status: 'WORKING', pullRequests: [43] };
  const state = { builtAt: new Date().toISOString(), main: { state: 'STOP' }, issues: [row] };
  await page.route('**/api/pane*', route => route.fulfill(json({ state, settings: {}, agents: [], live: [] })));
  await page.route('**/api/issue?*', route => route.fulfill(json(detail)));
  await page.route('**/api/machine?*', route => {
    const query = new URL(route.request().url()).searchParams;
    asked.push(query.toString());
    const kind = query.get('kind') ?? 'issue';
    return route.fulfill(json(machines[kind]));
  });
  await page.goto(new URL('mod/', url).href);
  const pane = page.locator('section.pane[aria-label="tf"] .mod-pane');
  await pane.locator('.issue-row[data-number="42"] .title').click({ timeout: WAIT_MS });
  const diagram = pane.locator('.issue-view section.machine[data-machine="issue"]');
  await diagram.waitFor({ timeout: WAIT_MS });
  return { diagram, asked };
};

const lit = (machine: Locator) => machine.locator(':scope > .diagram svg g.node.current');

// mermaid draws after the view, so the lit node is waited for rather than read at once.
const litOne = (machine: Locator) => lit(machine).waitFor({ timeout: WAIT_MS });

const input = (machine: Locator, name: string) => machine.locator(`[data-input="${name}"]`).textContent();

const query = (fields: Record<string, string>) => new URLSearchParams(fields).toString();

/** An opened machine is drawn by mermaid from its README's flowchart, with only the node of its current state lit. */
describe('The review site draws machines as their flowcharts', () => {
  /** The issue's own machine: its flowchart drawn as SVG, its AGENT state as the subroutine node, and no row of names. */
  test("An opened issue draws its machine's flowchart with its current state lit", async () => {
    const { diagram } = await opened();

    await litOne(diagram);
    expect(await lit(diagram).count()).toBe(1);
    expect((await lit(diagram).textContent())?.trim()).toBe('agent.md: issue');
    expect(await diagram.locator(':scope > .diagram svg g.node').count()).toBe(6);
    expect(await diagram.locator(':scope > .states').count()).toBe(0);
  }, 60_000);

  /** The issue's pull request opens on a click: its machine's flowchart lit at WAIT, and its inputs. */
  test('A click on the pull request opens its machine with its state lit and its inputs', async () => {
    const { diagram, asked } = await opened();
    const pull = diagram.locator('section.machine[data-machine="pull-request"]');

    await pull.getByRole('button', { name: 'pull-request machine' }).click({ timeout: WAIT_MS });
    await litOne(pull);

    expect(asked).toContain(query({ kind: 'pull-request', number: '43' }));
    expect((await lit(pull).textContent())?.trim()).toBe('WAIT');
    expect(await input(pull, 'newComments')).toBe('no');
    expect(await pull.getByRole('link', { name: '#43' }).getAttribute('href')).toBe(`https://github.com/${REPO}/pull/43`);
  }, 60_000);

  /** The issue's agent opens on a click: the agent machine's flowchart lit at DELIVER, and its inputs. */
  test('A click on the agent opens its machine with its state lit and its inputs', async () => {
    const { diagram, asked } = await opened();
    const agent = diagram.locator('section.machine[data-machine="agent"]');

    await agent.getByRole('button', { name: 'agent machine' }).click({ timeout: WAIT_MS });
    await litOne(agent);

    expect(asked).toContain(query({ kind: 'agent', of: 'issue', number: '42' }));
    expect((await lit(agent).textContent())?.trim()).toBe('DELIVER');
    expect(await input(agent, 'hasCommits')).toBe('yes');
  }, 60_000);
});
