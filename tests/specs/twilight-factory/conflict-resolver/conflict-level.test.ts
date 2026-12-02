import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
const commentedOn = (log: string, number: number) =>
  requestLog(log).filter(({ method, url }) => method === 'POST' && url.endsWith(`/issues/${number}/comments`)).length;

// Both conflict. tf already started a resolver on #41 at its head before a restart; #44 got a push since its last try.
test('After a restart, it starts the conflict resolver only on a pull request whose head it has not tried', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: 'conflict-resolver/tried',
    log: requests.log,
    env: { GH_TOKEN: 'gho_conflict', PI_CODING_AGENT_DIR: agentDir(), TF_POLL_MS: '50' },
  });
  await requests.next(isResolver);
  const checks = requestLog(requests.log).filter(isConflictCheck).length;
  await requests.next(() => requestLog(requests.log).filter(isConflictCheck).length > checks + 2);
  const resolvers = requestLog(requests.log).filter(isResolver).map(({ body }) => String(body));
  expect(resolvers).toHaveLength(1);
  expect(resolvers[0]).toContain('pull/44');
  expect(commentedOn(requests.log, 44)).toBe(1);
  expect(commentedOn(requests.log, 41)).toBe(0);
});
