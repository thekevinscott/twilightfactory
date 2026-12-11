/**
 * A review card about code shows the flagged commit's diff the way GitHub does: removed lines red, added green, line
 * numbers, the flagged line lit with its comment inline, and controls that reveal more lines (#1504). Diffs are read
 * from the review server with tf's loop running, and cards from the review site in a browser (#2370).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;

interface Line {
  kind: 'add' | 'del' | 'ctx';
  old: number | null;
  new: number | null;
  text: string;
}
interface Hunk {
  oldStart: number;
  newStart: number;
  lines: Line[];
}
interface DiffFile {
  path: string;
  hunks: Hunk[];
  lines: string[];
}

const before = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
const after = [...before.slice(0, 14), 'changed 15', 'added', ...before.slice(15)];

const ctx = (old: number, now: number): Line => ({ kind: 'ctx', old, new: now, text: `line ${old}` });

const HUNK: Hunk = {
  oldStart: 12,
  newStart: 12,
  lines: [
    ctx(12, 12),
    ctx(13, 13),
    ctx(14, 14),
    { kind: 'del', old: 15, new: null, text: 'line 15' },
    { kind: 'add', old: null, new: 15, text: 'changed 15' },
    { kind: 'add', old: null, new: 16, text: 'added' },
    ctx(16, 17),
    ctx(17, 18),
    ctx(18, 19),
  ],
};

const FILE: DiffFile = { path: 'src/a.ts', hunks: [HUNK], lines: after };

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const serve = (cwd: string, env: NodeJS.ProcessEnv = process.env) => {
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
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

// The review server for `cwd` with tf's loop running there.
const serveWithLoop = async (cwd: string) => {
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review_diff' });
  return serve(cwd, env);
};

const diffOf = async (url: string, hash: string) => (await fetch(`${url}api/reviews/${hash}/diff`)).json();

const commitAs = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const flag = (cwd: string, hash: string, toml: string) => {
  const dir = path.join(cwd, '.tf', 'review', hash);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), toml);
};

// The review site showing one card, with tf's loop stubbed at the browser: /api/reviews lists `review`, and its diff
// answers `files` and `merge`. Returns once the card has its diff and its evidence is open, showing its full diff toggle.
const openCard = async (review: Record<string, unknown>, files: DiffFile[], merge: string | null) => {
  const url = await serve(gitRepo());
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/pane*', route =>
    route.fulfill(json({ state: { builtAt: new Date().toISOString(), main: { state: 'STOP' }, issues: [] }, settings: {}, agents: [] })),
  );
  await page.route('**/api/reviews', route => route.fulfill(json([review])));
  await page.route('**/api/reviews/*/diff', route => route.fulfill(json({ files, merge })));
  await page.route('**/api/reviews/*/pull-request', route => route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));
  await page.goto(url);
  // The diff sits in the card's collapsed evidence (#2586).
  await page.locator('#reviews summary', { hasText: /evidence/i }).click({ timeout: WAIT_MS });
  await page.locator('#reviews [data-full]').waitFor({ timeout: WAIT_MS });
  return { page, url };
};

const drawn = (page: Page) => page.locator('#reviews').innerHTML();

// The diff's code rows, top to bottom, as the card numbers them.
const rows = (page: Page) =>
  page.locator('#reviews .diff tr.ctx, #reviews .diff tr.add, #reviews .diff tr.del').evaluateAll(each =>
    each.map(row => {
      const [old, now, code] = [...(row as HTMLTableRowElement).cells].map(cell => cell.textContent ?? '');
      const sign = row.querySelector('.sign')?.textContent ?? '';
      return { old: old ? Number(old) : null, new: now ? Number(now) : null, text: (code ?? '').slice(sign.length) };
    }),
  );

const lineOf = ({ old, new: now, text }: Line) => ({ old, new: now, text });

/**
 * The server cuts the diff down to the hunk around the flagged line and sends the whole file too, so the card can
 * expand without another request.
 */
test("A file flag's diff is its commit's hunk at that line, numbered, and the file to expand into", async () => {
  const cwd = gitRepo();
  const git = (...args: string[]) => commitAs(cwd, ...args);
  mkdirSync(path.join(cwd, 'src'));
  writeFileSync(path.join(cwd, 'src', 'a.ts'), `${before.join('\n')}\n`);
  git('add', 'src');
  git('commit', '-q', '-m', 'before');
  writeFileSync(path.join(cwd, 'src', 'a.ts'), `${after.join('\n')}\n`);
  git('commit', '-q', '-am', 'after');
  const commit = git('rev-parse', 'HEAD');
  flag(cwd, 'ffff', `target = "file"\ncommit = "${commit.slice(0, 8)}"\nfile = "src/a.ts"\nline = 15\nlevel = 3\ncomment = "A shortcut."\n`);

  const url = await serveWithLoop(cwd);
  expect(await diffOf(url, 'ffff')).toEqual({ files: [FILE], merge: null });
}, 60_000);

/**
 * The review server asks tf's loop for diffs; when no loop runs it answers 503 instead of reading git itself. Kevin,
 * #1474: "if tf is down the frontend should be down too".
 */
test("With no loop running, the review server answers a flag's diff that tf isn't running", async () => {
  const cwd = gitRepo();
  flag(cwd, 'ffff', 'target = "pr"\nlevel = 3\ncomment = "A shortcut."\n');
  const runtime = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  const url = await serve(cwd, { ...process.env, XDG_RUNTIME_DIR: runtime });

  const answer = await fetch(`${url}api/reviews/ffff/diff`);
  expect(answer.status).toBe(503);
  expect(await answer.json()).toEqual({ error: "tf isn't running" });
}, 30_000);

/**
 * A pr flag covers the whole pull request, so its diff spans every file the merge changed. With no merge to find, it
 * falls back to the flagged commit alone.
 */
test("A pr flag's diff is its pull request's merge, or only its own commit when nothing merged it", async () => {
  const cwd = gitRepo();
  const git = (...args: string[]) => commitAs(cwd, ...args);
  writeFileSync(path.join(cwd, 'a.ts'), 'a\n');
  writeFileSync(path.join(cwd, 'b.ts'), 'b\n');
  git('add', 'a.ts', 'b.ts');
  git('commit', '-q', '-m', 'Start');
  git('checkout', '-q', '-b', 'issue-12');
  writeFileSync(path.join(cwd, 'a.ts'), 'a2\n');
  git('commit', '-q', '-am', 'Add the failing spec');
  const first = git('rev-parse', 'HEAD');
  writeFileSync(path.join(cwd, 'b.ts'), 'b2\n');
  git('commit', '-q', '-am', 'Fix it');
  git('checkout', '-q', '-b', 'issue-13');
  writeFileSync(path.join(cwd, 'c.ts'), 'c\n');
  git('add', 'c.ts');
  git('commit', '-q', '-m', 'Unmerged');
  const unmerged = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', 'issue-12', '-m', 'Merge pull request #12 from someone/issue-12', '-m', 'Fix it');
  const merge = git('rev-parse', 'HEAD');
  flag(cwd, 'aaaa', `target = "pr"\ncommit = "${first}"\nlevel = 2\ncomment = "A guess."\n`);
  flag(cwd, 'bbbb', `target = "pr"\ncommit = "${unmerged}"\nlevel = 2\ncomment = "A guess."\n`);

  const url = await serveWithLoop(cwd);
  const whole = (await diffOf(url, 'aaaa')) as { merge: string | null; files: DiffFile[] };
  expect(whole.merge).toBe(merge);
  expect(whole.files.map(file => file.path)).toEqual(['a.ts', 'b.ts']);

  const own = (await diffOf(url, 'bbbb')) as { merge: string | null; files: DiffFile[] };
  expect(own.merge).toBeNull();
  expect(own.files.map(file => file.path)).toEqual(['c.ts']);
}, 60_000);

const PR_REVIEW = {
  hash: 'aaaa',
  target: 'pr',
  commit: 'abcdef12',
  file: null,
  line: null,
  level: 2,
  html: '<p>A guess.</p>',
  source: 'issue #1504',
  created: null,
  images: [],
  reviewed: false,
  reviewedBy: null,
  reviewedOn: null,
  pending: false,
};

/**
 * When the card falls back to one commit, it says so, so Kevin doesn't take a partial diff for the whole pull request.
 */
test("A pr flag's card says when it shows only its own commit because no merge commit was found", async () => {
  const NOTE = /no merge commit/i;
  expect(await drawn((await openCard(PR_REVIEW, [FILE], null)).page)).toMatch(NOTE);
  expect(await drawn((await openCard(PR_REVIEW, [FILE], 'fedcba98')).page)).not.toMatch(NOTE);
}, 60_000);

/**
 * Expanding a hunk adds context lines in steps until it reaches the top or bottom of the file, where its control goes
 * away. The styles colour added, removed and flagged lines.
 */
test('A review card draws the diff with the flagged line lit, the comment inline, and expand controls that reveal more lines', async () => {
  const review = { ...PR_REVIEW, hash: 'ffff', target: 'file', file: 'src/a.ts', line: 15, level: 3, html: '<p>A shortcut.</p>' };
  const { page, url } = await openCard(review, [FILE], null);
  const card = await drawn(page);
  expect(card).toMatch(/<tr class="del"[^>]*>[\s\S]*?line 15/);
  expect(card).toMatch(/<tr class="add flagged"[^>]*>[\s\S]*?changed 15/);
  // The comment also leads the card, above its evidence (#2586), so its inline copy is the last one.
  expect(card.lastIndexOf(review.html)).toBeGreaterThan(card.indexOf('changed 15'));
  expect(card.lastIndexOf(review.html)).toBeLessThan(card.indexOf('>added<'));
  expect(card).toMatch(/<button[^>]*data-expand="up"/);
  expect(card).toMatch(/<button[^>]*data-expand="down"/);

  const press = (way: 'up' | 'down') => page.locator(`#reviews [data-expand="${way}"]`).click();
  await press('up');
  expect((await rows(page))[0]).toEqual(lineOf(ctx(2, 2)));
  await press('up');
  expect((await rows(page))[0]).toEqual(lineOf(ctx(1, 1)));
  expect(await drawn(page)).not.toMatch(/data-expand="up"/);

  await press('down');
  expect((await rows(page)).at(-1)).toEqual(lineOf(ctx(28, 29)));
  await press('down');
  expect((await rows(page)).at(-1)).toEqual(lineOf(ctx(30, 31)));
  expect(await drawn(page)).not.toMatch(/data-expand="down"/);

  const css = await (await fetch(`${url}style.css`)).text();
  expect(css).toMatch(/\.add\b[^{]*\{[^}]*background/);
  expect(css).toMatch(/\.del\b[^{]*\{[^}]*background/);
  expect(css).toMatch(/\.flagged\b[^{]*\{[^}]*\S/);
}, 60_000);
