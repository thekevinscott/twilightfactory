/**
 * A file browser on the review site for main's head: highlighted source with numbered, linkable lines, and markdown
 * rendered with a toggle to its source (#1629). It is one VS Code view, like a codespace: a folder tree that expands in
 * place beside the open file, with no page load while browsing, and the URL tracks the open file (#1965).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

// The first page builds VS Code's modules, so it waits longer than the other review specs.
const WAIT_MS = 60_000;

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
  return { url, page, cwd };
};

// VS Code's explorer: one row per folder or file, with its depth.
const tree = (page: Page) =>
  page
    .locator('.explorer-folders-view [role="treeitem"]')
    .evaluateAll(rows => rows.map(item => `${item.getAttribute('aria-level')} ${item.getAttribute('aria-label')}`));

const row = (page: Page, name: string) => page.locator('.explorer-folders-view').getByRole('treeitem', { name, exact: true });

// The editor draws each line in a div of its own, placed by its top, with spaces as no-break spaces.
const editorText = (page: Page) =>
  page.locator('.monaco-editor .view-line').evaluateAll(lines =>
    lines
      .map(line => ({ top: Number.parseFloat((line as HTMLElement).style.top), text: (line.textContent ?? '').replaceAll('\u00a0', ' ') }))
      .sort((a, b) => a.top - b.top)
      .map(line => line.text),
  );

// A page load drops this mark.
const stay = (page: Page) => page.evaluate(() => Object.assign(globalThis, { tfStayed: true }));
const stayed = (page: Page) => page.evaluate(() => (globalThis as { tfStayed?: boolean }).tfStayed === true);

/**
 * The browser shows main's head, not the working tree, so an uncommitted draft never appears. Folders sort before
 * files, and browsing never loads a new page.
 */
test("The files page is one view: main's folder tree expands in place, and a file opens beside it, highlighted", async () => {
  const { page } = await openSite();
  await page.getByRole('link', { name: 'files' }).click();

  await row(page, 'docs').waitFor({ timeout: WAIT_MS });
  expect(await tree(page)).toEqual(['1 docs', '1 src', '1 README.md']);
  await stay(page);

  await row(page, 'docs').click();
  await row(page, 'guide.md').waitFor({ timeout: WAIT_MS });
  await row(page, 'src').click();
  await row(page, 'main.ts').waitFor({ timeout: WAIT_MS });
  expect(await tree(page)).toEqual(['1 docs', '2 guide.md', '2 README.md', '1 src', '2 main.ts', '1 README.md']);

  await row(page, 'main.ts').click();
  await page.locator('.monaco-editor .view-lines', { hasText: 'return greeting;' }).waitFor({ timeout: WAIT_MS });
  expect(new URL(page.url()).pathname).toBe('/files/src/main.ts');
  expect(await editorText(page)).toEqual(['const greeting = "hi";', 'export function hello() {', '  return greeting;', '}', '']);
  expect(await page.locator('.monaco-editor .line-numbers').allInnerTexts()).toEqual(['1', '2', '3', '4', '5']);
  const colors = await page.locator('.monaco-editor .view-lines span span').evaluateAll(spans => new Set(spans.map(span => getComputedStyle(span).color)).size);
  expect(colors).toBeGreaterThan(1);

  expect(await stayed(page)).toBe(true);
}, 120_000);

/** A `#L` link can be shared, so opening one selects that line, and selecting another line updates the link. */
test('A link to a file with #L opens it with that line selected, and selecting a line puts it in the URL', async () => {
  const { url, page } = await openSite();
  await page.goto(new URL('files/src/main.ts#L2', url).href);

  await page.locator('.monaco-editor .view-lines', { hasText: 'return greeting;' }).waitFor({ timeout: WAIT_MS });
  await page.locator('.monaco-editor .line-numbers.active-line-number', { hasText: '2' }).waitFor({ timeout: WAIT_MS });
  expect(await row(page, 'main.ts').getAttribute('aria-level')).toBe('2');

  // VS Code's margin draws over the line number and takes its clicks.
  const number = await page.locator('.monaco-editor .line-numbers', { hasText: '3' }).boundingBox();
  await page.mouse.click((number?.x ?? 0) + (number?.width ?? 0) / 2, (number?.y ?? 0) + (number?.height ?? 0) / 2);
  await expect.poll(() => new URL(page.url()).hash, { timeout: WAIT_MS }).toBe('#L3');
  expect(new URL(page.url()).pathname).toBe('/files/src/main.ts');
}, 120_000);

/** Markdown reads best rendered, but Kevin sometimes needs the raw text, so the source opens in its place. */
test('A markdown file opens rendered, its source opens in its place, and the URL follows the open file', async () => {
  const { url, page } = await openSite();
  await page.goto(new URL('files/docs/guide.md', url).href);
  await stay(page);

  const rendered = async () => {
    for (const frame of page.frames()) {
      if (
        (await frame
          .locator('h1', { hasText: 'Guide' })
          .count()
          .catch(() => 0)) > 0
      ) {
        return frame.locator('em').textContent();
      }
    }
  };
  await expect.poll(rendered, { timeout: WAIT_MS }).toBe('words');

  await page.getByRole('button', { name: 'Reopen as source file' }).click();
  await page.locator('.monaco-editor .view-lines', { hasText: '# Guide' }).waitFor({ timeout: WAIT_MS });
  expect(new URL(page.url()).pathname).toBe('/files/docs/guide.md');

  await row(page, 'src').click();
  await row(page, 'main.ts').click();
  await page.locator('.monaco-editor .view-lines', { hasText: 'return greeting;' }).waitFor({ timeout: WAIT_MS });
  expect(new URL(page.url()).pathname).toBe('/files/src/main.ts');
  expect(await stayed(page)).toBe(true);
}, 120_000);

// The rendered markdown sits in a webview's frame; its text, once a frame draws the heading.
const renderedText = async (page: Page, heading: string) => {
  for (const frame of page.frames()) {
    const h1 = frame.locator('h1', { hasText: heading });
    if ((await h1.count().catch(() => 0)) > 0) {
      return frame.locator('body').textContent();
    }
  }
};

/**
 * Under trains main moves several times an hour, and the files tab says it shows main's head (#1629). So an open tab
 * that Kevin refreshes lists what main gained, and a file he reopens shows main's new text, not what it held when the
 * tab first loaded (#2267).
 */
test("After main moves, Refresh lists main's new files and a reopened README shows main's new text", async () => {
  const { url, page, cwd } = await openSite();
  await page.goto(new URL('files/README.md', url).href);
  await expect.poll(() => renderedText(page, 'Demo repo'), { timeout: WAIT_MS }).toContain('Top readme.');
  await page
    .locator('.tabs-container .tab')
    .getByRole('button', { name: /^Close/ })
    .click();
  await expect.poll(() => page.locator('.tabs-container .tab').count(), { timeout: WAIT_MS }).toBe(0);

  writeFileSync(path.join(cwd, 'new.txt'), 'brand new\n');
  writeFileSync(path.join(cwd, 'README.md'), '# Demo repo\n\nMain moved.\n');
  git(cwd, 'add', 'new.txt', 'README.md');
  git(cwd, 'commit', '-q', '-m', 'main moves');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');

  await page.locator('.explorer-folders-view').hover();
  await page.getByRole('button', { name: 'Refresh Explorer' }).click();
  await expect.poll(() => tree(page), { timeout: WAIT_MS }).toContain('1 new.txt');

  await row(page, 'README.md').click();
  await expect.poll(() => renderedText(page, 'Demo repo'), { timeout: WAIT_MS }).toContain('Main moved.');
}, 120_000);
