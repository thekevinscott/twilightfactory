/**
 * `tf throughput` reports the time `main` spends failing. Unlike the merges it counts, that comes from main's tests runs,
 * which it reads through tf's loop (#3218).
 */
import { execFile, execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const merged = (cwd: string, branch: string, pullRequest: number, lines: number, at: string) => {
  const env = { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, env, stdio: 'ignore' });
  git('checkout', '-q', '-b', branch);
  writeFileSync(path.join(cwd, `${branch}.txt`), Array.from({ length: lines }, (_, line) => `${line}\n`).join(''));
  git('add', '.');
  git('commit', '-q', '-m', branch);
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', `Merge pull request #${pullRequest} from thekevinscott/${branch}`, branch);
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
};

// A tests run on main, as GitHub lists it: `at` is when it finished.
const run = (id: number, conclusion: string, at: string) => ({
  id,
  status: 'completed',
  conclusion,
  created_at: at,
  updated_at: at,
  head_sha: `${id}`.padStart(40, '0'),
  display_title: 'Tests (plain)',
  html_url: `https://github.com/thekevinscott/twilightfactory/actions/runs/${id}`,
});

/**
 * Main is failing from its first failed tests run to the next passing one (#3218). Throughput reads those runs from the
 * loop and counts the minutes main spent failing on each day, splitting a spell at midnight, and lists each spell. A
 * day main failed on with no merges still shows.
 */
test.skip('tf throughput counts the time main spends failing per day', async () => {
  const fixture = mkdtempSync(path.join(tmpdir(), 'tf-failing-'));
  cpSync(fileURLToPath(new URL('../../fixtures/chat-context/repo', import.meta.url)), fixture, { recursive: true });
  writeFileSync(
    path.join(fixture, 'api.github.com/repos/thekevinscott/twilightfactory/actions/workflows/tests.yml/runs.json'),
    JSON.stringify({
      total_count: 6,
      workflow_runs: [
        run(6, 'success', '2026-12-08T01:30:00Z'),
        run(5, 'failure', '2026-12-07T23:00:00Z'),
        run(4, 'success', '2026-12-07T13:20:00Z'),
        run(3, 'failure', '2026-12-07T12:20:00Z'),
        run(2, 'failure', '2026-12-07T11:00:00Z'),
        run(1, 'success', '2026-12-07T09:00:00Z'),
      ],
    }),
  );
  const cwd = gitRepo();
  merged(cwd, 'issue-5', 7, 10, '2026-12-07T10:00:00Z');
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture), GH_TOKEN: 'gho_throughput', TZ: 'UTC' });

  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'throughput', '--since', '2026-12-07', '--json'], { cwd, env, encoding: 'utf8' });
  const report = JSON.parse(stdout);

  expect(report.days).toMatchObject([
    { day: '2026-12-07', merges: 1, failingMinutes: 200 },
    { day: '2026-12-08', merges: 0, failingMinutes: 90 },
  ]);
  expect(report.failing).toEqual([
    { from: '2026-12-07T11:00:00Z', to: '2026-12-07T13:20:00Z', minutes: 140 },
    { from: '2026-12-07T23:00:00Z', to: '2026-12-08T01:30:00Z', minutes: 150 },
  ]);
}, 60_000);
