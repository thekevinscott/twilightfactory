import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, onTestFinished, test } from 'vitest';

// #1446: the review site lists .tf/review/*/comment.toml (#1445), read through dirsql, and marks one reviewed.

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const cli = `${root}packages/twilight-factory/dist/cli.js`;
const { parse } = createRequire(`${root}packages/twilight-factory/package.json`)('smol-toml') as typeof import('smol-toml');

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

const review = (cwd: string, hash: string, toml: string, images: Record<string, Buffer> = {}) => {
  const dir = path.join(cwd, '.tf', 'review', hash);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), toml);
  for (const [name, bytes] of Object.entries(images)) { writeFileSync(path.join(dir, name), bytes); }
};

const flag = (level: number, comment: string, reviewed = '') =>
  `target = "pr"\ncommit = "abc1234"\nlevel = ${level}\ncomment = """\n${comment}\n"""\n${reviewed}`;

const serve = (cwd: string, port: number) => {
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${port}\n`);
  const child: ChildProcess = spawn('node', [cli, 'review-server'], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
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

interface Listed { hash: string; level: number; html: string; images: string[]; reviewed: boolean }

const list = async (url: string) => (await (await fetch(`${url}api/reviews`)).json()) as Listed[];

test('The review site lists review files unreviewed first, by level, with the comment as HTML and its images', async () => {
  const cwd = gitRepo();
  review(cwd, 'aaaa', flag(2, 'A **guess** made alone.'));
  review(cwd, 'bbbb', flag(0, 'Already seen.', '\n[reviewed]\nby = "Kevin"\non = 2026-12-01\n'));
  review(cwd, 'cccc', flag(0, 'Changes a machine.'), { 'shot.png': PNG });
  const url = await serve(cwd, 45_000 + Math.floor(Math.random() * 5000));

  const answer = await fetch(`${url}api/reviews`);
  expect(answer.headers.get('content-type')).toContain('application/json');
  const rows = (await answer.json()) as Listed[];
  expect(rows.map(({ hash, reviewed }) => [hash, reviewed])).toEqual([['cccc', false], ['aaaa', false], ['bbbb', true]]);
  expect(rows[1]?.html).toContain('<strong>guess</strong>');
  expect(rows[0]?.images).toEqual(['shot.png']);
  expect(rows[1]?.images).toEqual([]);

  const image = await fetch(`${url}api/reviews/cccc/shot.png`);
  expect(image.status).toBe(200);
  expect(Buffer.from(await image.arrayBuffer())).toEqual(PNG);
}, 30_000);

test('Marking a review file reviewed writes [reviewed] by and on into it', async () => {
  const cwd = gitRepo();
  review(cwd, 'dddd', flag(1, 'Could lose work.'));
  const url = await serve(cwd, 45_000 + Math.floor(Math.random() * 5000));

  const answer = await fetch(`${url}api/reviews/dddd/reviewed`, { method: 'POST' });
  expect(answer.status).toBe(200);

  const written = parse(readFileSync(path.join(cwd, '.tf', 'review', 'dddd', 'comment.toml'), 'utf8')) as Record<string, unknown>;
  expect(written.comment).toBe('Could lose work.\n');
  const reviewed = written.reviewed as Record<string, unknown>;
  expect(typeof reviewed.by).toBe('string');
  expect(reviewed.by).not.toBe('');
  expect(reviewed.on).toBeInstanceOf(Date);
  await expect.poll(async () => (await list(url)).find(({ hash }) => hash === 'dddd')?.reviewed, { timeout: 10_000 }).toBe(true);
}, 30_000);
