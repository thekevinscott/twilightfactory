import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startIssueAgent } from './start-issue-agent.ts';

// Agents' questions don't reach the chat: tf's agents get no contact_supervisor and no intercom instructions (#512).

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/issue-agent/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const firstAgentRequest = async (terminal: Parameters<typeof startTf>[0]) => {
  const requests = await proxyRequests();
  const env = proxyEnv('subagents/working', requests.log);
  const term = terminal(`env -C ${gitRepo()} ${cli.join(' ')} pi`, {
    cols: 120,
    rows: 40,
    env: { ...env, GH_TOKEN: 'gho_issue_agent_start', PI_CODING_AGENT_DIR: agentDir(), TF_POLL_MS: '50', TF_REFRESH_MS: '200' },
  });
  await startIssueAgent(term);
  const request = await requests.next(({ url }) => url.includes('/chat/completions'));
  return request.body as string;
};

test('It gives its agents no tool to ask the chat', async ({ terminal }) => {
  const body = await firstAgentRequest(terminal);
  expect(body).toContain('"tools"');
  expect(body).not.toContain('contact_supervisor');
}, 45_000);

test('It gives its agents no instructions to ask the chat', async ({ terminal }) => {
  const body = await firstAgentRequest(terminal);
  expect(body).not.toContain('Intercom orchestration channel');
}, 45_000);
