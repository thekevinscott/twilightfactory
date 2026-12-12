/**
 * The docs site as a reader sees it, in a browser against the built site, so a refactor can't drop a page or its content unnoticed (#1532).
 */
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const docs = path.join(root, 'packages/docs');
const vitepress = path.join(docs, 'node_modules/.bin/vitepress');
const github = 'https://github.com/thekevinscott/twilightfactory';
// biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub Actions expression, not a JS template.
const headSha = '${{ github.event.workflow_run.head_sha }}';
const readme = (machine: string) => `${github}/blob/main/packages/state-machines/${machine}/README.md`;

let browser: Browser;
let server: Server | undefined;
let site: string;

// vitepress serve reads only the configured outDir, so the build goes there (gitignored).
// Empty test and package trees leave out the per-spec internals pages, which the crawl skips and which made the build slow (#3049).
beforeAll(async () => {
  const empty = mkdtempSync(path.join(tmpdir(), 'tf-docs-empty-'));
  execFileSync(vitepress, ['build'], { cwd: docs, stdio: 'pipe', env: { ...process.env, TF_DOCS_TESTS: empty, TF_DOCS_PACKAGES: empty } });
  // In process on port 0, since `vitepress serve` prints the port it was given, not the one it got (#2511).
  const { serve } = (await import(path.join(docs, 'node_modules/vitepress/dist/node/index.js'))) as { serve: (options: object) => Promise<{ server: Server }> };
  ({ server } = await serve({ root: docs, port: 0 }));
  if (!server.listening) {
    await once(server, 'listening');
  }
  site = `http://localhost:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  server?.close();
});

const open = async (url: string) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const broken: string[] = [];
  page.on('response', reply => {
    if (reply.url().startsWith(site) && reply.status() >= 400) {
      broken.push(`${reply.status()} ${reply.url()}`);
    }
  });
  const response = await page.goto(new URL(url, site).href);
  return { page, status: response?.status(), broken };
};

const hrefs = (page: Page, selector: string) => page.locator(selector).evaluateAll(links => links.map(link => (link as HTMLAnchorElement).href));

const internal = (href: string) => {
  const url = new URL(href);
  return url.origin === site ? url.pathname : undefined;
};

/** Crawls every internal link from the index and fails on any 4xx page or asset. The per-spec internals pages are left to internals.test.ts (#1526), since crawling them all outlasts the timeout. */
test.skip('Every page linked from the docs site, starting at its index, loads with no missing page or asset', async () => {
  const seen = new Set<string>();
  const queue = ['/'];
  const failures: string[] = [];
  while (queue.length > 0) {
    const pathname = queue.shift() as string;
    if (seen.has(pathname)) {
      continue;
    }
    seen.add(pathname);
    const { page, status, broken } = await open(pathname);
    if (status !== 200) {
      failures.push(`${status} ${pathname}`);
    }
    failures.push(...broken);
    const links = await hrefs(page, 'a[href]');
    for (const href of links) {
      const next = internal(href);
      // The internals section's page per spec is internals.test.ts's (#1526); crawling all of them outlasts the timeout.
      const specPage = next?.startsWith('/internals/') && next !== '/internals/';
      if (next !== undefined && !specPage && !seen.has(next)) {
        queue.push(next);
      }
    }
    await page.close();
  }
  expect(failures).toEqual([]);
  expect([...seen].sort()).toEqual(['/', '/how-it-works.html', '/incidents.html', '/internals/']);
}, 60_000);

/** The nav and sidebar are how a reader finds each page, so their entries and order are fixed. */
test.skip('The docs nav links how it works, internals, incidents and GitHub, and the sidebar lists the introduction and those pages', async () => {
  const { page } = await open('/');
  const nav = await page.locator('.VPNavBarMenu a').evaluateAll(links => links.map(link => [link.textContent?.trim(), (link as HTMLAnchorElement).href]));
  expect(nav).toEqual([
    ['How it works', `${site}/how-it-works.html`],
    ['Internals', `${site}/internals/`],
    ['Incidents', `${site}/incidents.html`],
    ['GitHub', github],
  ]);
  const sidebar = await page.locator('.VPSidebar a').evaluateAll(links => links.map(link => [link.textContent?.trim(), (link as HTMLAnchorElement).href]));
  expect(sidebar).toEqual([
    ['Introduction', `${site}/`],
    ['How it works', `${site}/how-it-works.html`],
    ['Internals', `${site}/internals/`],
    ['Incidents', `${site}/incidents.html`],
  ]);
  await page.close();
}, 30_000);

/** The index is the first thing a reader sees, so it must state tf's principles and point to the state machine docs. */
test.skip('The docs index explains merge by default and links how it works and the state machines', async () => {
  const { page } = await open('/');
  expect(await page.title()).toBe('Twilight Factory');
  await expect(page.locator('.vp-doc h1').textContent()).resolves.toContain('Twilight Factory');
  // biome-ignore lint/performance/useDomNodeTextContent: the text a reader sees.
  const text = await page.locator('.vp-doc').innerText();
  for (const principle of [
    'Merge by default.',
    'Main moves only on a green batch.',
    'A failed batch splits.',
    'The culprit goes back to its agent.',
    'One gate.',
    'Tests are the spec.',
    'Review applies going forward.',
    'Releases come from green commits.',
  ]) {
    expect(text).toContain(principle);
  }
  const links = await hrefs(page, '.vp-doc a');
  expect(links).toContain(`${site}/how-it-works.html`);
  for (const machine of ['system', 'issue', 'pull-request', 'agent', 'train']) {
    expect(links).toContain(readme(machine));
  }
  await page.close();
}, 30_000);

/** The how-it-works page must cover the loop and stored state, and link every machine's README as the source of truth. */
test.skip('The how-it-works page describes the loop, links each state machine README, and says tf stores no state', async () => {
  const { page } = await open('/how-it-works.html');
  expect(await page.title()).toBe('How it works | Twilight Factory');
  await expect(page.locator('.vp-doc h1').textContent()).resolves.toContain('How it works');
  const headings = await page.locator('.vp-doc h2').evaluateAll(nodes => nodes.map(node => node.textContent?.replace(/​|#/g, '').trim()));
  expect(headings).toEqual(['The state machines', 'No stored state']);
  // biome-ignore lint/performance/useDomNodeTextContent: the text a reader sees.
  const text = await page.locator('.vp-doc').innerText();
  expect(text).toContain('tf is a deterministic loop.');
  expect(text).toContain('tf stores no state.');
  expect(text).toContain("Under trains, tf doesn't test main on its own.");
  const links = await hrefs(page, '.vp-doc a');
  for (const machine of ['system', 'issue', 'pull-request', 'agent', 'scheduled', 'train']) {
    expect(links).toContain(readme(machine));
  }
  await page.close();
}, 30_000);

/** The deploy must ship the exact commit that passed, not whatever main points to when the workflow starts. */
test.skip('The docs workflow builds the commit a passing Tests run tested and deploys that build', () => {
  const workflow = parse(readFileSync(path.join(root, '.github/workflows/docs.yml'), 'utf8'));
  const [job] = Object.values(workflow.jobs) as { steps: { uses?: string; with?: Record<string, string>; run?: string; 'working-directory'?: string }[] }[];
  const step = (uses: string) => job.steps.find(s => s.uses?.startsWith(uses));
  expect(step('actions/checkout')?.with?.ref).toBe(headSha);
  const build = job.steps.find(s => s.run?.includes('pnpm run build'));
  expect(build?.['working-directory']).toBe('packages/docs');
  expect(step('actions/upload-pages-artifact')?.with?.path).toBe('packages/docs/.vitepress/dist');
  expect(step('actions/deploy-pages')).toBeDefined();
});
