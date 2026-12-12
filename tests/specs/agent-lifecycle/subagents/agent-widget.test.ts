/**
 * tf's background agents stay out of Pi's async subagent widget, which is for the chat's own subagents (#196). The spec drives a real tf in a terminal against a GitHub fixture and a fake model.
 */
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';
import { startIssueAgent } from './start-issue-agent.ts';

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/issue-agent/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

/** The fake model's every turn runs `sleep 5`, so the issue agent on #91 keeps working and its row shows 🟡. The chat shows neither the agent's session nor the async widget for it. */
test.skip("It keeps a running tf agent out of Pi's chat", async ({ terminal }) => {
  const { term } = await startTf(terminal, {
    fixture: 'subagents/working',
    env: { GH_TOKEN: 'gho_issue_agent_widget', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
    cols: 120,
    rows: 40,
  });
  await startIssueAgent(term);
  await expectTerminal(term.getByText(/#91\s+🟡/)).toBeVisible({ timeout: 15_000 });
  await expect(expectTerminal(term.getByText('issue-agent [fresh]')).toBeVisible({ timeout: 5000 })).rejects.toThrow();
  await expectTerminal(term.getByText('async subagent')).notToBeVisible();
}, 45_000);
