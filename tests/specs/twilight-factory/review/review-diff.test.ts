import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, onTestFinished, test } from 'vitest';

// #1504: a review card about code shows the flagged commit's diff like GitHub: removed lines red, added green, line
// numbers, the flagged line lit with the comment inline, and controls above and below a hunk that reveal more lines.

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);

interface Line { kind: 'add' | 'del' | 'ctx'; old: number | null; new: number | null; text: string }
interface Hunk { oldStart: number; newStart: number; lines: Line[] }
interface DiffFile { path: string; hunks: Hunk[]; lines: string[] }

type Card = (review: Record<string, unknown>, files?: DiffFile[]) => string;
type Expand = (file: DiffFile, hunk: number, way: 'up' | 'down') => DiffFile;
const load = async () => ({
  card: ((await import(new URL('card.js', site).href).catch(() => ({}))) as { card?: Card }).card,
  expand: ((await import(new URL('diff.js', site).href).catch(() => ({}))) as { expand?: Expand }).expand,
});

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

const serve = (cwd: string) => {
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${45_000 + Math.floor(Math.random() * 5000)}\n`);
  const child: ChildProcess = spawn('node', [`${root}packages/twilight-factory/dist/cli.js`, 'review-server'], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  onTestFinished(() => { child.kill('SIGKILL'); });
  return new Promise<string>((resolve, reject) => {
    let out = '';
    child.stdout?.on('data', chunk => {
      out += String(chunk);
      if (out.includes('\n')) { resolve(out.split('\n')[0] ?? ''); }
    });
    child.on('exit', code => reject(new Error(`review-server exited ${code} before printing a URL`)));
  });
};

test("The review server answers a file flag with its commit's hunk at that line, numbered, and the file to expand into", async () => {
  const cwd = gitRepo();
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
  mkdirSync(path.join(cwd, 'src'));
  writeFileSync(path.join(cwd, 'src', 'a.ts'), `${before.join('\n')}\n`);
  git('add', '.');
  git('commit', '-q', '-m', 'before');
  writeFileSync(path.join(cwd, 'src', 'a.ts'), `${after.join('\n')}\n`);
  git('commit', '-q', '-am', 'after');
  const commit = git('rev-parse', 'HEAD');
  const dir = path.join(cwd, '.tf', 'review', 'ffff');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), `target = "file"\ncommit = "${commit.slice(0, 8)}"\nfile = "src/a.ts"\nline = 15\nlevel = 3\ncomment = "A shortcut."\n`);
  const url = await serve(cwd);

  const answer = await fetch(`${url}api/reviews/ffff/diff`);
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ files: [FILE] });
}, 30_000);

test('A review card draws the diff with the flagged line lit, the comment inline, and expand controls that reveal more lines', async () => {
  const { card, expand } = await load();
  expect(card).toBeTypeOf('function');
  expect(expand).toBeTypeOf('function');
  if (card === undefined || expand === undefined) { return; }

  const review = {
    hash: 'ffff', target: 'file', commit: 'abcdef12', file: 'src/a.ts', line: 15, level: 3, html: '<p>A shortcut.</p>',
    source: 'issue #1504', created: null, images: [], reviewed: false, reviewedBy: null, reviewedOn: null, pending: false,
  };
  const drawn = card(review, [FILE]);
  expect(drawn).toMatch(/<tr class="del"[^>]*>[\s\S]*?line 15/);
  expect(drawn).toMatch(/<tr class="add flagged"[^>]*>[\s\S]*?changed 15/);
  expect(drawn.indexOf(review.html)).toBeGreaterThan(drawn.indexOf('changed 15'));
  expect(drawn.indexOf(review.html)).toBeLessThan(drawn.indexOf('>added<'));
  expect(drawn).toMatch(/<button[^>]*data-expand="up"/);
  expect(drawn).toMatch(/<button[^>]*data-expand="down"/);

  const up = expand(FILE, 0, 'up');
  expect(up.hunks[0]).toMatchObject({ oldStart: 2, newStart: 2 });
  expect(up.hunks[0]?.lines[0]).toEqual(ctx(2, 2));
  const top = expand(up, 0, 'up');
  expect(top.hunks[0]?.lines[0]).toEqual(ctx(1, 1));
  expect(card(review, [top])).not.toMatch(/data-expand="up"/);

  const down = expand(FILE, 0, 'down');
  expect(down.hunks[0]?.lines.at(-1)).toEqual(ctx(28, 29));
  const bottom = expand(down, 0, 'down');
  expect(bottom.hunks[0]?.lines.at(-1)).toEqual(ctx(30, 31));
  expect(card(review, [bottom])).not.toMatch(/data-expand="down"/);

  const css = readFileSync(new URL('style.css', site), 'utf8');
  expect(css).toMatch(/\.add\b[^{]*\{[^}]*background/);
  expect(css).toMatch(/\.del\b[^{]*\{[^}]*background/);
  expect(css).toMatch(/\.flagged\b[^{]*\{[^}]*\S/);
});
