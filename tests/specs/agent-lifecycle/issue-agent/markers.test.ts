/**
 * tf counts its asked and resumed markers only on a line of their own, outside code (#515). The spec drives a real tf in a terminal against a GitHub fixture and a fake model.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/issue-agent/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const isAgent = ({ url }: { url: string }) => url.startsWith('https://llm.fixture/');
const isResume = ({ method, url, body }: { method: string; url: string; body: string }) =>
  method === 'POST' && url.endsWith('/issues/91/comments') && body.includes('<!-- tf:resumed -->');

/** #91 has a comment that quotes both markers in prose, inside backticks, as #377's audit comment did. Only a marker on a line of its own, as tf writes it, counts, so the resume says 1 of 3 and the agent still starts. */
test.skip("A comment that quotes tf's markers in prose neither stops the issue's agents nor counts as a new agent", async ({ terminal }) => {
  const requests = await proxyRequests();
  const cwd = gitRepo();
  execFileSync('git', ['worktree', 'add', '-q', '.worktrees/issue-91', '-b', 'issue-91', 'origin/main'], { cwd });
  await startTf(terminal, {
    fixture: 'issue-agent/quoted-marker',
    log: requests.log,
    cwd,
    env: { GH_TOKEN: 'gho_issue_agent_quoted_marker', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
    cols: 120,
    rows: 40,
  });
  const resume = await requests.next(isResume);
  expect(JSON.parse(resume.body).body).toContain('(1 of 3)');
  await requests.next(isAgent);
}, 45_000);
