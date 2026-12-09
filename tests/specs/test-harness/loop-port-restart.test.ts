/**
 * The review site reads tf's loop over its port, not its socket. When a spec says GitHub changed, the harness starts a
 * new loop on the new fixture, and the port must answer from that loop as soon as the harness returns. Otherwise the
 * old loop keeps the port and the site shows the old fixture until it dies, which flaked the system tab's spec
 * (#2424).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { LOOP_HOST, portFor } from '../../../packages/twilight-factory/src/loop-port.ts';

const REPO = 'thekevinscott/twilightfactory';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const write = (dir: string, file: string, body: unknown) => {
  const at = path.join(dir, 'api.github.com', file);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, JSON.stringify(body));
};

const pull = (number: number, ref: string, sha: string) => ({
  number,
  node_id: `PR_node${number}`,
  title: `#${number}`,
  body: null,
  html_url: `https://github.com/${REPO}/pull/${number}`,
  draft: false,
  user: { login: 'thekevinbot' },
  head: { ref, sha },
  base: { ref: 'main' },
  labels: [],
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  closed_at: null,
  merged_at: null,
  auto_merge: null,
});

// A train of one pull request, #11, whose "Train tests" run has the given status.
const setUp = () => {
  const cwd = gitRepo();
  git(cwd, 'checkout', '-q', '--detach', 'refs/remotes/origin/main');
  writeFileSync(path.join(cwd, 'pr-11.txt'), '11\n');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', 'pull request #11');
  const rider = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'checkout', '-q', '--detach', 'refs/remotes/origin/main');
  git(cwd, 'merge', '-q', '--no-ff', '-m', `Train: ${rider}`, rider);
  const train = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'update-ref', 'refs/remotes/origin/train', train);
  git(cwd, 'checkout', '-q', 'main');
  const fixture = (status: string, conclusion: string | null) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tf-port-fixture-'));
    const repo = `repos/${REPO}`;
    write(dir, `${repo}/pulls.json`, [pull(11, 'issue-11', rider), pull(20, 'train', train)]);
    const detail = (number: number, body: string) => ({ number, title: `#${number}`, body, mergeable: 'MERGEABLE', closingIssuesReferences: { nodes: [] } });
    write(dir, 'graphql#PullRequestDetails.json', {
      data: { repository: { pr11: detail(11, ''), pr20: detail(20, `Riders:\n- #11 at ${rider}`) } },
    });
    write(dir, `${repo}/actions/workflows/train-tests.yml/runs?head_sha=${train}.json`, {
      total_count: 1,
      workflow_runs: [
        {
          id: 1,
          status,
          conclusion,
          head_sha: train,
          display_title: 'Tests',
          html_url: `https://github.com/${REPO}/actions/runs/1`,
          created_at: '2026-12-01T00:00:00Z',
          updated_at: '2026-12-01T00:10:00Z',
          run_started_at: '2026-12-01T00:00:00Z',
        },
      ],
    });
    return dir;
  };
  return { cwd, fixture };
};

const trainState = async (port: number) => {
  const answer = await fetch(`http://${LOOP_HOST}:${port}/system`).catch(() => undefined);
  const body = answer?.ok ? ((await answer.json()) as { lanes: { branch: string; state: string }[] }) : undefined;
  return body?.lanes.find(({ branch }) => branch === 'train')?.state;
};

/**
 * Once a spec's fixture switch returns, a read on the loop's port no longer reaches the loop that held the old fixture
 * (#2424).
 */
test("The loop's port answers from the new loop once a spec says GitHub changed", async () => {
  const { cwd, fixture } = setUp();
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture('in_progress', null), log), GH_TOKEN: 'gho_port' });
  const sockets = path.join(env.XDG_RUNTIME_DIR ?? '', 'twilightfactory');
  const [socket] = readdirSync(sockets).filter(file => file.endsWith('.sock'));
  const port = portFor(path.join(sockets, socket ?? ''));
  await expect.poll(() => trainState(port), { timeout: 20_000, interval: 200 }).toBe('testing');

  proxyEnv(fixture('completed', 'success'), log);
  expect(await trainState(port)).not.toBe('testing');
}, 60_000);
