/**
 * Marks made on the review site gather on one branch with one pull request, so a review session doesn't open a pull
 * request per card (#2592). With hundreds of flags, one pull request a click would flood the trains.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, onTestFinished, test } from 'vitest';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const cli = `${root}packages/twilight-factory/dist/cli.js`;
const { parse } = createRequire(`${root}packages/twilight-factory/package.json`)('smol-toml') as typeof import('smol-toml');

const HASHES = ['aaa1', 'bbb2', 'ccc3'];

const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd: dir, encoding: 'utf8' }).trim();

// A checkout whose origin/main holds four unreviewed flags, pushing to a bare origin.
const checkout = () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.git', 'info', 'exclude'), '.twilightfactory.toml\n.twilightfactory/\n');
  for (const hash of [...HASHES, 'ddd4']) {
    const dir = path.join(cwd, '.tf', 'review', hash);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, 'comment.toml'),
      `target = "pr"\ncommit = "abc1234"\nlevel = 1\ncomment = "Flag ${hash}."\nsource = "issue #2592"\ncreated = 2026-12-10T11:30:00Z\n`,
    );
  }
  git(cwd, 'add', '.tf');
  git(cwd, 'commit', '-q', '-m', 'flags');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const bare = mkdtempSync(path.join(tmpdir(), 'tf-review-origin-'));
  execFileSync('git', ['init', '-q', '--bare', bare]);
  git(cwd, 'config', 'remote.origin.pushurl', bare);
  return { cwd, bare, main: git(cwd, 'rev-parse', 'HEAD') };
};

const serve = (cwd: string, log: string) => {
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review' });
  const child: ChildProcess = spawn('node', [cli, 'review-server'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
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

// The pull requests tf opened, and what the first one's branch holds against main: its base, the files it changes and
// each file's [reviewed] table.
const pullRequests = (bare: string, main: string, log: string) => {
  const requests = requestLog(loopLog(log));
  const opened = requests.filter(({ method, url }) => method === 'POST' && url.endsWith('/repos/thekevinscott/twilightfactory/pulls'));
  const { head } = JSON.parse(opened[0]?.body ?? '{"head":"main"}') as { head: string };
  const files = git(bare, 'diff', '--name-only', main, head).split('\n').filter(Boolean);
  const reviewed = files.map(file => (parse(git(bare, 'show', `${head}:${file}`)) as Record<string, unknown>).reviewed);
  return { opened: opened.length, base: git(bare, 'merge-base', main, head), files, reviewed };
};

const marked = (main: string) => ({
  opened: 1,
  base: main,
  files: HASHES.map(hash => `.tf/review/${hash}/comment.toml`),
  reviewed: HASHES.map(() => ({ by: expect.any(String), on: expect.any(Date) })),
});

interface Listed {
  hash: string;
  reviewed: boolean;
  pending: boolean;
}

const pending = async (url: string) => ((await (await fetch(`${url}api/reviews`)).json()) as Listed[]).filter(row => row.pending).map(({ hash }) => hash);

/** Three "Mark reviewed" clicks, one after another, land on one branch behind one pull request (#2592). */
test('Marking three review files one by one opens one pull request that marks all three', async () => {
  const { cwd, bare, main } = checkout();
  const { log } = await proxyRequests();
  const url = await serve(cwd, log);

  for (const hash of HASHES) {
    const answer = await fetch(`${url}api/reviews/${hash}/reviewed`, { method: 'POST' });
    expect(answer.status).toBe(200);
  }

  expect(pullRequests(bare, main, log)).toMatchObject(marked(main));
  expect(git(cwd, 'status', '--porcelain')).toBe('');
  expect(await pending(url)).toEqual(HASHES);
}, 60_000);

/** "Mark all on this pull request reviewed" marks every named flag in one go, on that same one pull request (#2592). */
test('Marking several review files at once opens one pull request that marks them all', async () => {
  const { cwd, bare, main } = checkout();
  const { log } = await proxyRequests();
  const url = await serve(cwd, log);

  const answer = await fetch(`${url}api/reviews/reviewed?hashes=${HASHES.join(',')}`, { method: 'POST' });
  expect(answer.status).toBe(200);

  expect(pullRequests(bare, main, log)).toMatchObject(marked(main));
  expect(await pending(url)).toEqual(HASHES);
}, 60_000);
