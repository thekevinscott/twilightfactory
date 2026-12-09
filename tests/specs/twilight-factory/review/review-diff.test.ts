/**
 * A review card about code shows the flagged commit's diff the way GitHub does: removed lines red, added green, line
 * numbers, the flagged line lit with its comment inline, and controls that reveal more lines (#1504).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, onTestFinished, test } from 'vitest';
import { reviewDiff } from '../../../../packages/twilight-factory/src/review-files.ts';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);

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

type Card = (review: Record<string, unknown>, files?: DiffFile[], merge?: string | null) => string;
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

const serve = (cwd: string, env: NodeJS.ProcessEnv) => {
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${45_000 + Math.floor(Math.random() * 5000)}\n`);
  const child: ChildProcess = spawn('node', [`${root}packages/twilight-factory/dist/cli.js`, 'review-server'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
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

const commitAs = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const flag = (cwd: string, hash: string, toml: string) => {
  const dir = path.join(cwd, '.tf', 'review', hash);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), toml);
};

/**
 * The server cuts the diff down to the hunk around the flagged line and sends the whole file too, so the card can
 * expand without another request.
 */
test("A file flag's diff is its commit's hunk at that line, numbered, and the file to expand into", async () => {
  const cwd = gitRepo();
  const git = (...args: string[]) => commitAs(cwd, ...args);
  mkdirSync(path.join(cwd, 'src'));
  writeFileSync(path.join(cwd, 'src', 'a.ts'), `${before.join('\n')}\n`);
  git('add', '.');
  git('commit', '-q', '-m', 'before');
  writeFileSync(path.join(cwd, 'src', 'a.ts'), `${after.join('\n')}\n`);
  git('commit', '-q', '-am', 'after');
  const commit = git('rev-parse', 'HEAD');
  flag(cwd, 'ffff', `target = "file"\ncommit = "${commit.slice(0, 8)}"\nfile = "src/a.ts"\nline = 15\nlevel = 3\ncomment = "A shortcut."\n`);

  expect(await reviewDiff(cwd, 'ffff')).toEqual({ files: [FILE], merge: null });
}, 30_000);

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
  const cwd = mkdtempSync(path.join(tmpdir(), 'tf-review-pr-diff-'));
  const git = (...args: string[]) => commitAs(cwd, ...args);
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(cwd, 'a.ts'), 'a\n');
  writeFileSync(path.join(cwd, 'b.ts'), 'b\n');
  git('add', '.');
  git('commit', '-q', '-m', 'Start');
  git('checkout', '-q', '-b', 'issue-12');
  writeFileSync(path.join(cwd, 'a.ts'), 'a2\n');
  git('commit', '-q', '-am', 'Add the failing spec');
  const first = git('rev-parse', 'HEAD');
  writeFileSync(path.join(cwd, 'b.ts'), 'b2\n');
  git('commit', '-q', '-am', 'Fix it');
  git('checkout', '-q', '-b', 'issue-13');
  writeFileSync(path.join(cwd, 'c.ts'), 'c\n');
  git('add', '.');
  git('commit', '-q', '-m', 'Unmerged');
  const unmerged = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', 'issue-12', '-m', 'Merge pull request #12 from someone/issue-12', '-m', 'Fix it');
  const merge = git('rev-parse', 'HEAD');
  flag(cwd, 'aaaa', `target = "pr"\ncommit = "${first}"\nlevel = 2\ncomment = "A guess."\n`);
  flag(cwd, 'bbbb', `target = "pr"\ncommit = "${unmerged}"\nlevel = 2\ncomment = "A guess."\n`);

  const whole = await reviewDiff(cwd, 'aaaa');
  expect(whole.merge).toBe(merge);
  expect(whole.files.map(file => file.path)).toEqual(['a.ts', 'b.ts']);

  const own = await reviewDiff(cwd, 'bbbb');
  expect(own.merge).toBeNull();
  expect(own.files.map(file => file.path)).toEqual(['c.ts']);
}, 30_000);

/**
 * When the card falls back to one commit, it says so, so Kevin doesn't take a partial diff for the whole pull request.
 */
test("A pr flag's card says when it shows only its own commit because no merge commit was found", async () => {
  const { card } = await load();
  expect(card).toBeTypeOf('function');
  if (card === undefined) {
    return;
  }
  const review = {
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
  const NOTE = /no merge commit/i;
  expect(card(review, [FILE], null)).toMatch(NOTE);
  expect(card(review, [FILE], 'fedcba98')).not.toMatch(NOTE);
});

/**
 * Expanding a hunk adds context lines in steps until it reaches the top or bottom of the file, where its control goes
 * away. The styles colour added, removed and flagged lines.
 */
test('A review card draws the diff with the flagged line lit, the comment inline, and expand controls that reveal more lines', async () => {
  const { card, expand } = await load();
  expect(card).toBeTypeOf('function');
  expect(expand).toBeTypeOf('function');
  if (card === undefined || expand === undefined) {
    return;
  }

  const review = {
    hash: 'ffff',
    target: 'file',
    commit: 'abcdef12',
    file: 'src/a.ts',
    line: 15,
    level: 3,
    html: '<p>A shortcut.</p>',
    source: 'issue #1504',
    created: null,
    images: [],
    reviewed: false,
    reviewedBy: null,
    reviewedOn: null,
    pending: false,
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
