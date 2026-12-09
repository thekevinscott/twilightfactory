/**
 * A file browser on the review site, like GitHub's Code tab: folders and files at main's head with a breadcrumb, a
 * folder's README below its list, highlighted source with numbered, linkable lines, and markdown rendered with a toggle
 * to its source (#1629).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;

const FILES: Record<string, string> = {
  'README.md': '# Demo repo\n\nTop readme.\n',
  'src/main.ts': 'const greeting = "hi";\nexport function hello() {\n  return greeting;\n}\n',
  'docs/README.md': '# Docs folder\n\nRead me in docs.\n',
  'docs/guide.md': '# Guide\n\nSome *words*.\n',
};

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

// The files are committed on origin/main; a draft left in the working tree is not.
const openSite = async () => {
  const cwd = gitRepo();
  for (const [name, text] of Object.entries(FILES)) {
    mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
    writeFileSync(path.join(cwd, name), text);
  }
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', 'files');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  writeFileSync(path.join(cwd, 'src', 'draft.ts'), 'export const draft = 1;\n');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${45_000 + Math.floor(Math.random() * 5000)}\n`);
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review' });
  const url = await serve(cwd, env);
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.goto(url);
  return { url, page };
};

const entries = async (page: Page, first: string) => {
  await page.locator('.entries').getByRole('link', { name: first, exact: true }).waitFor({ timeout: WAIT_MS });
  return page.locator('.entries a').allInnerTexts();
};

/**
 * The browser shows main's head, not the working tree, so an uncommitted draft never appears. Folders sort before
 * files, as on GitHub.
 */
test("The files page lists main's folders with a breadcrumb and README, and opens a file with numbered, highlighted lines", async () => {
  const { page } = await openSite();
  await page.getByRole('link', { name: 'files' }).click();

  expect(await entries(page, 'docs')).toEqual(['docs', 'src', 'README.md']);
  expect(await page.locator('.readme h1').textContent()).toBe('Demo repo');

  await page.locator('.entries').getByRole('link', { name: 'docs', exact: true }).click();
  expect(await entries(page, 'guide.md')).toEqual(['guide.md', 'README.md']);
  expect(new URL(page.url()).pathname).toBe('/files/docs');
  expect(await page.locator('nav.crumbs').textContent()).toContain('docs');
  const readme = page.locator('.readme h1', { hasText: 'Docs folder' });
  await readme.waitFor({ timeout: WAIT_MS });
  const list = await page.locator('.entries').boundingBox();
  const below = await readme.boundingBox();
  expect(below?.y ?? 0).toBeGreaterThan((list?.y ?? 0) + (list?.height ?? 0) - 1);

  await page.locator('nav.crumbs').getByRole('link', { name: 'twilightfactory', exact: true }).click();
  await page.locator('.entries').getByRole('link', { name: 'src', exact: true }).click();
  expect(await entries(page, 'main.ts')).toEqual(['main.ts']);
  await page.locator('.entries').getByRole('link', { name: 'main.ts', exact: true }).click();

  await page.locator('table.source tr#L4').waitFor({ timeout: WAIT_MS });
  expect(new URL(page.url()).pathname).toBe('/files/src/main.ts');
  expect(await page.locator('table.source td.num').allInnerTexts()).toEqual(['1', '2', '3', '4']);
  expect(await page.locator('table.source tr#L3 td.code').textContent()).toBe('  return greeting;');
  expect(await page.locator('table.source td.code span').count()).toBeGreaterThan(0);
  expect(await page.locator('nav.crumbs').textContent()).toMatch(/src\s*\/\s*main\.ts/);
}, 45_000);

/** A `#L` link can be shared, so opening one in a fresh page marks that line and only that line. */
test('A line number links to its line with #L, and opening that link marks the line', async () => {
  const { url, page } = await openSite();
  await page.goto(new URL('files/src/main.ts', url).href);
  await page.locator('table.source tr#L3').waitFor({ timeout: WAIT_MS });

  await page.locator('table.source tr#L3 td.num a').click();
  expect(new URL(page.url()).hash).toBe('#L3');
  await page.locator('table.source tr#L3.selected').waitFor({ timeout: WAIT_MS });

  const other = await browser.newPage();
  onTestFinished(() => other.close());
  await other.goto(new URL('files/src/main.ts#L2', url).href);
  await other.locator('table.source tr#L2.selected').waitFor({ timeout: WAIT_MS });
  expect(await other.locator('table.source tr.selected').count()).toBe(1);
}, 45_000);

/** Markdown reads best rendered, but Kevin sometimes needs the raw text, so one toggle switches between the two. */
test('A markdown file renders, and a toggle shows its source', async () => {
  const { url, page } = await openSite();
  await page.goto(new URL('files/docs/guide.md', url).href);

  await page.locator('.markdown h1', { hasText: 'Guide' }).waitFor({ timeout: WAIT_MS });
  expect(await page.locator('.markdown em').textContent()).toBe('words');

  await page.getByRole('button', { name: 'Source' }).click();
  await page.locator('table.source tr#L1').waitFor({ timeout: WAIT_MS });
  expect(await page.locator('table.source tr#L1 td.code').textContent()).toBe('# Guide');

  await page.getByRole('button', { name: 'Preview' }).click();
  await page.locator('.markdown h1', { hasText: 'Guide' }).waitFor({ timeout: WAIT_MS });
}, 45_000);
