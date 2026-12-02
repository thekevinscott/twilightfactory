import { cpSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/conflict-resolver/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const isResolver = ({ url }: { url: string }) => url.startsWith('https://llm.fixture/');
const isConflictCheck = ({ method, url }: { method: string; url: string }) => method === 'GET' && url.endsWith('/pulls/41');
const isMarker = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/issues/41/comments');

// #41's comments already hold tf's marker for its head sha41, as after a restart. A resolver starts within
// about two seconds of the first check (see the next test), so tf watches for longer than that.
test('It does not start the conflict resolver again on a head it already started one on', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: 'conflict-resolver/started',
    log: requests.log,
    env: { GH_TOKEN: 'gho_conflict_started', PI_CODING_AGENT_DIR: agentDir(), TF_POLL_MS: '50' },
  });
  await requests.next(() => requestLog(requests.log).filter(isConflictCheck).length > 3);
  await sleep(4000);
  expect(requestLog(requests.log).filter(isResolver)).toHaveLength(0);
  expect(requestLog(requests.log).filter(isMarker)).toHaveLength(0);
});

test('It marks the head on the pull request and starts the resolver in .worktrees/conflict-<N>', async ({ terminal }) => {
  const requests = await proxyRequests();
  const { cwd } = await startTf(terminal, {
    fixture: 'pr-pane/conflicted-resolving',
    log: requests.log,
    env: { GH_TOKEN: 'gho_conflict_worktree', PI_CODING_AGENT_DIR: agentDir(), TF_POLL_MS: '50' },
  });
  await requests.next(isResolver);
  const [marker] = requestLog(requests.log).filter(isMarker);
  expect(String(marker?.body)).toContain('<!-- tf:conflict sha41 -->');
  expect(existsSync(path.join(cwd, '.worktrees', 'conflict-41'))).toBe(true);
});
