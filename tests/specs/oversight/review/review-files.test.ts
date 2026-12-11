/**
 * The review site lists the flag files under .tf/review/ (#1445) and marks one reviewed (#1446). It reads and writes
 * through tf's loop, which holds the one dirsql instance (#1474), so each spec starts a loop.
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

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

const review = (cwd: string, hash: string, toml: string, images: Record<string, Buffer> = {}) => {
  const dir = path.join(cwd, '.tf', 'review', hash);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), toml);
  for (const [name, bytes] of Object.entries(images)) {
    writeFileSync(path.join(dir, name), bytes);
  }
};

const flag = (level: number, comment: string, reviewed = '') =>
  `target = "pr"\ncommit = "abc1234"\nlevel = ${level}\ncomment = """\n${comment}\n"""\nsource = "issue #1445"\ncreated = 2026-12-07T11:30:00Z\n${reviewed}`;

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

interface Listed {
  hash: string;
  level: number;
  html: string;
  images: string[];
  reviewed: boolean;
  source: string | null;
  created: string | null;
  pending: boolean;
}

const list = async (url: string) => (await (await fetch(`${url}api/reviews`)).json()) as Listed[];

/**
 * The most pressing flags come first: unreviewed before reviewed, then by level. Comments render from markdown and
 * images in the flag's folder are served beside it.
 */
test('The review site lists review files unreviewed first, by level, with the comment as HTML and its images', async () => {
  const cwd = gitRepo();
  review(cwd, 'aaaa', flag(2, 'A **guess** made alone.'));
  review(cwd, 'bbbb', flag(0, 'Already seen.', '\n[reviewed]\nby = "Kevin"\non = 2026-12-01\n'));
  review(cwd, 'cccc', flag(0, 'Changes a machine.'), { 'shot.png': PNG });
  const { log } = await proxyRequests();
  const url = await serve(cwd, log);

  const answer = await fetch(`${url}api/reviews`);
  expect(answer.headers.get('content-type')).toContain('application/json');
  const rows = (await answer.json()) as Listed[];
  expect(rows.map(({ hash, reviewed }) => [hash, reviewed])).toEqual([
    ['cccc', false],
    ['aaaa', false],
    ['bbbb', true],
  ]);
  expect(rows[1]?.html).toContain('<strong>guess</strong>');
  expect(rows[1]).toMatchObject({ source: 'issue #1445', created: '2026-12-07T11:30:00.000Z' });
  expect(rows[0]?.images).toEqual(['shot.png']);
  expect(rows[1]?.images).toEqual([]);

  const image = await fetch(`${url}api/reviews/cccc/shot.png`);
  expect(image.status).toBe(200);
  expect(Buffer.from(await image.arrayBuffer())).toEqual(PNG);
}, 30_000);

/**
 * Marking must leave the checkout clean, since tf pulls main there (#1460). So the [reviewed] write goes on a branch
 * from origin/main with its own pull request, and the card shows as pending until it merges.
 */
test('Marking a review file reviewed pushes [reviewed] by and on on a branch from main and opens a PR with auto-merge on', async () => {
  const cwd = gitRepo();
  const git = (dir: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  // The server's config and tf's per-checkout folder are this spec's setup, not the mark's doing.
  writeFileSync(path.join(cwd, '.git', 'info', 'exclude'), '.twilightfactory.toml\n.twilightfactory/\n');
  review(cwd, 'dddd', flag(1, 'Could lose work.'));
  git(cwd, 'add', '.tf');
  git(cwd, 'commit', '-q', '-m', 'flag');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const main = git(cwd, 'rev-parse', 'HEAD');
  const bare = mkdtempSync(path.join(tmpdir(), 'tf-review-origin-'));
  execFileSync('git', ['init', '-q', '--bare', bare]);
  git(cwd, 'config', 'remote.origin.pushurl', bare);
  const { log } = await proxyRequests();
  const url = await serve(cwd, log);

  const answer = await fetch(`${url}api/reviews/dddd/reviewed`, { method: 'POST' });
  expect(answer.status).toBe(200);
  expect(await answer.json()).toMatchObject({ url: 'https://github.com/thekevinscott/twilightfactory/pull/901' });

  expect(git(cwd, 'status', '--porcelain')).toBe('');
  expect(git(bare, 'rev-parse', 'review-marks^')).toBe(main);
  expect(git(bare, 'diff', '--name-only', main, 'review-marks')).toBe('.tf/review/dddd/comment.toml');
  const written = parse(git(bare, 'show', 'review-marks:.tf/review/dddd/comment.toml')) as Record<string, unknown>;
  expect(written.comment).toBe('Could lose work.\n');
  const reviewed = written.reviewed as Record<string, unknown>;
  expect(typeof reviewed.by).toBe('string');
  expect(reviewed.by).not.toBe('');
  expect(reviewed.on).toBeInstanceOf(Date);

  const requests = requestLog(loopLog(log));
  const created = requests.find(({ method, url: sent }) => method === 'POST' && sent.endsWith('/repos/thekevinscott/twilightfactory/pulls'));
  expect(JSON.parse(created?.body ?? '{}')).toMatchObject({ head: 'review-marks', base: 'main' });
  const autoMerge = requests.find(({ body }) => body.includes('EnableAutoMerge'));
  expect(JSON.parse(autoMerge?.body ?? '{}').variables).toMatchObject({ pullRequestId: 'PR_kwDOreview901', mergeMethod: 'MERGE' });

  expect((await list(url)).find(({ hash }) => hash === 'dddd')).toMatchObject({ reviewed: false, pending: true });
}, 30_000);

/**
 * A flag's comment comes in four labeled parts, Changed, Why, Risk and Check, so Kevin finds what to act on without
 * reading a paragraph (#2593). Each part renders under its label, and Check sits apart from the rest. A flag written
 * before the parts existed renders as plain markdown, as it always has.
 */
test('A comment in labeled parts renders each part under its label with Check set apart; an old comment renders as before', async () => {
  const cwd = gitRepo();
  review(
    cwd,
    'eeee',
    flag(
      0,
      'Changed: A forked pull request now lands on its own.\nWhy: Trains cannot merge forks (#2447).\nRisk: A **broken** fork could land untested.\nCheck: That a forked pull request lands on its own.',
    ),
  );
  review(cwd, 'ffff', flag(2, 'A **guess** made alone. Check: nothing, for the record.'));
  const { log } = await proxyRequests();
  const url = await serve(cwd, log);

  const rows = await list(url);
  const parts = rows.find(({ hash }) => hash === 'eeee')?.html ?? '';
  const labeled = [...parts.matchAll(/<section class="flag-part" data-part="(?<part>\w+)">\s*<h4>(?<label>\w+)<\/h4>/g)].map(match => [
    match.groups?.part,
    match.groups?.label,
  ]);
  expect(labeled).toEqual([
    ['changed', 'Changed'],
    ['why', 'Why'],
    ['risk', 'Risk'],
  ]);
  expect(parts).toContain('<strong>broken</strong>');
  expect(parts).toMatch(
    /<\/section>\s*<aside class="flag-check" data-part="check">\s*<h4>Check<\/h4>\s*<p>That a forked pull request lands on its own.<\/p>\s*<\/aside>/,
  );
  expect(parts).not.toContain('Changed:');

  expect(rows.find(({ hash }) => hash === 'ffff')?.html).toBe('<p>A <strong>guess</strong> made alone. Check: nothing, for the record.</p>\n');
}, 30_000);
