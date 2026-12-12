/**
 * The 248 flags from issue #1451 are a bulk conversion of old code markers, fragments written for someone reading the
 * code. They sit at level 4 so the review site deals them after the flags agents wrote for review (#2594).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { cpSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, onTestFinished, test } from 'vitest';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const cli = `${root}packages/twilight-factory/dist/cli.js`;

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
  reviewed: boolean;
  source: string | null;
}

/** Served over this repository's own flags, no unreviewed issue #1451 flag comes before an unreviewed one at level 3 or lower. */
test.skip('The review site deals no issue #1451 flag before a flag at level 3 or lower', async () => {
  const cwd = gitRepo();
  cpSync(path.join(root, '.tf', 'review'), path.join(cwd, '.tf', 'review'), { recursive: true });
  const { log } = await proxyRequests();
  const url = await serve(cwd, log);

  const rows = ((await (await fetch(`${url}api/reviews`)).json()) as Listed[]).filter(({ reviewed }) => !reviewed);
  const bulk = rows.filter(({ source }) => source === 'issue #1451');
  expect(bulk.length).toBeGreaterThan(0);
  const lastPressing = rows.findLastIndex(({ source, level }) => source !== 'issue #1451' && level <= 3);
  const early = rows.slice(0, lastPressing + 1).filter(({ source }) => source === 'issue #1451');
  expect(early.map(({ hash, level }) => `${hash} level ${level}`)).toEqual([]);
}, 60_000);
