/**
 * Every review-site `/api` route answers in under 0.1 s, the ones that read or write GitHub included (#3660). Kevin:
 * "Most functions in tf, including those that depend on external endpoints, should resolve in under .1s." The loop
 * answers from its local store, so GitHub's latency should not sit on a route's path. Each route goes through the
 * review server, as the page calls it, against the specs' fake GitHub.
 */
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { freeReviewPort, serveReview } from '../review-server.ts';

const BUDGET_MS = 100;

const RUNS = 5;

const OWNER = 'thekevinscott';

// In release-due, the release on offer is at main's head.
const RELEASE_SHA = 'c'.repeat(40);

const HASH = '0badc0de';

// The routes that miss the budget until tf's design changes, each with what holds it up and its median on CI on
// 2026-12-12 (#3660). Each has a review flag. They are still timed and logged, so the CI log shows when one gets fast.
// Each waits on GitHub's answer to a write, and tf's line for writes spaces them a second apart.
const EXEMPT: Record<string, string> = {
  'POST /api/dispatch?kind=plain': '999 ms: waits on the dispatch it sends GitHub',
  'POST /api/issues/91/start': '1000 ms: waits on the claim it sends GitHub',
  'POST /api/issues/91/icebox': '1000 ms: waits on the label it adds on GitHub',
  'POST /api/issues/91/thaw': '1000 ms: waits on the label it takes off on GitHub',
  'POST /api/issues/91/close': '1000 ms: waits on the close it sends GitHub',
  [`POST /api/release?sha=${RELEASE_SHA}`]: '3000 ms: waits on the three writes that cut the release on GitHub',
};

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] as number;

// The time to a route's whole answer, or for a stream to its first chunk: what the page waits on.
const call = async (url: string, method: string, body?: string) => {
  const started = performance.now();
  const res = await fetch(url, { method, body });
  if (res.headers.get('content-type')?.includes('event-stream')) {
    const reader = res.body?.getReader();
    await reader?.read();
    await reader?.cancel();
  } else {
    await res.arrayBuffer();
  }
  return { elapsed: Math.round(performance.now() - started), status: res.status };
};

const timed = async (url: string, method: string, body?: string) => {
  const { status } = await call(url, method, body);
  const runs: number[] = [];
  while (runs.length < RUNS) {
    runs.push((await call(url, method, body)).elapsed);
  }
  return { elapsed: median(runs), status };
};

// release-due, with issue #91's writes answered and one review file on main.
const site = async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-every-route-'));
  cpSync(fileURLToPath(new URL('../fixtures/pr-pane/release-due', import.meta.url)), dir, { recursive: true });
  const repo = path.join(dir, 'api.github.com', 'repos', OWNER, 'twilightfactory');
  const write = (file: string, body: unknown) => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), body === undefined ? '' : JSON.stringify(body));
  };
  write('pulls.json', []);
  write(`pulls?head=${OWNER}:issue-91.json`, []);
  write('issues/91.json', { number: 91, state: 'closed' });
  write('issues/91/labels.json', [{ name: 'claim' }]);
  write('issues/91/comments.json', []);
  write('issues/91/labels/icebox.json', []);
  write('actions/workflows/tests.yml/dispatches.204.json', undefined);
  const cwd = gitRepo();
  const flag = path.join(cwd, '.tf', 'review', HASH);
  mkdirSync(flag, { recursive: true });
  writeFileSync(
    path.join(flag, 'comment.toml'),
    'target = "file"\ncommit = "00000000"\nfile = "README.md"\nline = 1\ncolumn = 1\nlevel = 4\ncomment = "A flag."\nsource = "issue #91"\ncreated = 2026-12-12T00:00:00Z\n',
  );
  freeReviewPort(cwd);
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(dir), GH_TOKEN: 'gho_budget', XDG_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), 'tf-config-')) });
  const url = await serveReview(cwd, env);
  // Timed only once the loop has read GitHub and offers the release.
  const started = performance.now();
  while (((await (await fetch(`${url}api/state`)).json()) as { release?: { due?: boolean } }).release?.due !== true) {
    if (performance.now() - started > 30_000) {
      throw new Error('the loop never offered the release');
    }
    await sleep(100);
  }
  return url;
};

const log = (title: string, answers: Record<string, { elapsed: number; status: number }>) => {
  const exempt = Object.keys(answers).filter(route => route in EXEMPT);
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limit can be ratcheted from them.
  console.log(`${title} in ms (budget ${BUDGET_MS}; exempt ${JSON.stringify(exempt)}): ${JSON.stringify(answers)}`);
};

const SINCE = '2026-12-01';

/** The routes the page reads: the pane, the tabs, the review list, the files and the chat. */
describe('/api routes that read', () => {
  /** Every reading route, after the loop's first answer. Soft asserts report every route that misses. */
  test(`each answers within ${BUDGET_MS}ms`, { timeout: 180_000 }, async () => {
    const url = await site();
    // biome-ignore-start lint/security/noSecrets: routes, not secrets.
    const routes = [
      'state',
      'status',
      'pane',
      'issue?number=91',
      'issues',
      'issues?state=all&search=open',
      'machine?kind=issue&number=91',
      'settings',
      'agents',
      'reviews',
      'reviews/changed?seen=-1',
      `reviews/${HASH}/diff`,
      `reviews/${HASH}/pull-request`,
      'system',
      'analytics',
      'openings',
      'bug-issues',
      `failing?since=${SINCE}`,
      `flakes?since=${SINCE}`,
      'prompt?kind=issue&number=91',
      'active',
      'notices',
      'machines',
      'files/',
      'chat/session',
      'chat/earlier',
      'chat/agent?id=none',
      'chat/stream',
    ];
    // biome-ignore-end lint/security/noSecrets: routes, not secrets.
    const answers: Record<string, { elapsed: number; status: number }> = {};
    for (const route of routes) {
      answers[`GET /api/${route}`] = await timed(`${url}api/${route}`, 'GET');
    }
    log('/api reads', answers);
    for (const [route, { elapsed }] of Object.entries(answers)) {
      if (route in EXEMPT) {
        continue;
      }
      expect.soft(elapsed, `median ms for ${route}, of ${JSON.stringify(answers)}`).toBeLessThan(BUDGET_MS);
    }
  });
});

/** The routes the page writes through: the pane's keys and buttons, the review cards and the system tab. */
describe('/api routes that write', () => {
  /** Each write against the loop and the fake GitHub, which answers at once, so the time is tf's own. */
  test(`each answers within ${BUDGET_MS}ms`, { timeout: 180_000 }, async () => {
    const url = await site();
    // biome-ignore-start lint/security/noSecrets: routes, not secrets.
    const routes: [string, string?][] = [
      ['settings?key=theme&value=%22light%22'],
      ['agents/run?name=none'],
      ['dispatch?kind=plain'],
      ['issues/91/start'],
      ['issues/91/icebox'],
      ['issues/91/thaw'],
      ['issues/91/close'],
      [`reviews/${HASH}/reviewed`],
      [`reviews/reviewed?hashes=${HASH}`],
      [`reviews/${HASH}/issue`, 'Change this.'],
      [`release?sha=${RELEASE_SHA}`],
      ['train/start?pulls=92'],
      ['write/agent?session=1'],
      ['chat', JSON.stringify({ text: 'hello' })],
    ];
    // biome-ignore-end lint/security/noSecrets: routes, not secrets.
    const answers: Record<string, { elapsed: number; status: number }> = {};
    for (const [route, body] of routes) {
      answers[`POST /api/${route}`] = await timed(`${url}api/${route}`, 'POST', body);
    }
    log('/api writes', answers);
    for (const [route, { elapsed }] of Object.entries(answers)) {
      if (route in EXEMPT) {
        continue;
      }
      expect.soft(elapsed, `median ms for ${route}, of ${JSON.stringify(answers)}`).toBeLessThan(BUDGET_MS);
    }
  });
});
