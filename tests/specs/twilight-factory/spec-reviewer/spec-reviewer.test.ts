import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

// The agent dir points the spec-reviewer subagent at a fake model served from the fixture, so no real Claude starts.
const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/spec-reviewer/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

// A merge pulls main in the working directory, so tf runs in a throwaway repo.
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

test('It starts the spec reviewer once for each merged pull request that edits or deletes a spec', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: 'spec-reviewer/merged',
    log: requests.log,
    cwd: repo(),
    env: { GH_TOKEN: 'gho_spec', PI_CODING_AGENT_DIR: agentDir(), TF_POLL_MS: '50' },
  });
  await requests.next(() => requestLog(requests.log).filter(isReviewer).length >= 2);
  const polls = requestLog(requests.log).filter(isPoll).length;
  await requests.next(() => requestLog(requests.log).filter(isPoll).length > polls + 1);
  const reviewers = requestLog(requests.log).filter(isReviewer).map(({ body }) => String(body));
  expect(reviewers).toHaveLength(2);
  const [edited, deleted] = [reviewers.find(body => body.includes('pull/51')), reviewers.find(body => body.includes('pull/55'))];
  expect(edited).toContain('tests/specs/gh/gh.test.ts');
  expect(edited).toContain('Linked issues: #50.');
  expect(edited).not.toContain('The author says this spec change is fine.');
  expect(deleted).toContain('tests/specs/gh/conflicts.test.ts');
  expect(deleted).toContain('It links no issue.');
  for (const body of reviewers) { expect(body).not.toMatch(/pull\/5[234]\b/); }
});
