import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

const HOUR = 60 * 60 * 1000;

const copy = (name: string, prefix: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  cpSync(fileURLToPath(new URL(`../../../fixtures/${name}`, import.meta.url)), dir, { recursive: true });
  return dir;
};

// #61 and #62 merged an hour before tf started, #63 two days before. A static fixture cannot hold times relative to now.
const fixture = () => {
  const dir = copy('spec-reviewer/merged-before', 'tf-merged-before-');
  const file = path.join(dir, 'api.github.com/repos/thekevinscott/twilightfactory/pulls.json');
  const ago: Record<number, number> = { 61: HOUR, 62: HOUR, 63: 48 * HOUR };
  const pulls = JSON.parse(readFileSync(file, 'utf8')).map((pr: { number: number }) => {
    const at = new Date(Date.now() - (ago[pr.number] ?? 0)).toISOString();
    return Object.assign(pr, { updated_at: at, closed_at: at, merged_at: at });
  });
  writeFileSync(file, JSON.stringify(pulls));
  return dir;
};

const repo = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-spec-reviewer-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd: dir });
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'init');
  git('remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  return dir;
};

const isReviewer = ({ url }: { url: string }) => url.startsWith('https://llm.fixture/');
const isPoll = ({ method, url }: { method: string; url: string }) => method === 'GET' && /\/pulls(?:\?|$)/.test(url);
const commentedOn = (log: string, number: number) =>
  requestLog(log).filter(({ method, url }) => method === 'POST' && url.endsWith(`/issues/${number}/comments`)).length;

test('It starts the spec reviewer once for a pull request that merged before tf started, and not for one already reviewed or older than a day', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: fixture(),
    log: requests.log,
    cwd: repo(),
    env: { GH_TOKEN: 'gho_spec', PI_CODING_AGENT_DIR: copy('spec-reviewer/agent', 'tf-agent-'), TF_POLL_MS: '50' },
  });
  await requests.next(() => requestLog(requests.log).some(isReviewer));
  const polls = requestLog(requests.log).filter(isPoll).length;
  await requests.next(() => requestLog(requests.log).filter(isPoll).length > polls + 2);
  const reviewers = requestLog(requests.log).filter(isReviewer).map(({ body }) => String(body));
  expect(reviewers).toHaveLength(1);
  expect(reviewers[0]).toContain('pull/61');
  expect(commentedOn(requests.log, 61)).toBe(1);
  expect(commentedOn(requests.log, 62)).toBe(0);
  expect(commentedOn(requests.log, 63)).toBe(0);
});
