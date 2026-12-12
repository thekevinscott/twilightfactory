/**
 * Worktree and branch names for issues. tf and the mod find an issue's agent and PR by its worktree, so every worktree
 * for issue N is `issue-<N>` (#701). The spec reads the flake auditor's prompt from what `/flakes` sends its model, with
 * a fake model served from the fixture (#2370).
 */
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/flake-auditor/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const asksTheModel = ({ url }: { url: string }) => url.startsWith('https://llm.fixture/');

/** The auditor's prompt must say `issue-<issue>`, not `flake-<issue>`, so tf can match each fix's worktree to its issue (#701). */
test.skip("The flake auditor names each fix's worktree after its issue", async ({ terminal }) => {
  const requests = await proxyRequests();
  const { term } = await startTf(terminal, {
    fixture: 'flake-auditor/audit',
    log: requests.log,
    cols: 140,
    rows: 40,
    env: { GH_TOKEN: 'gho_worktree_names', PI_CODING_AGENT_DIR: agentDir() },
  });
  await expectTerminal(term.getByText('claude-opus-5-5')).toBeVisible();
  term.write('/flakes');
  // Commands typed during startup are held in the editor, so Enter is pressed until the auditor asks its model.
  await vi.waitFor(
    () => {
      if (requestLog(requests.log).some(asksTheModel)) {
        return;
      }
      term.keyEnter();
      throw new Error('the flake auditor has not started');
    },
    { timeout: 15_000, interval: 500 },
  );
  const prompt = String(requestLog(requests.log).find(asksTheModel)?.body);
  expect(prompt).toContain('git worktree add .worktrees/issue-<issue> -b issue-<issue> origin/main');
  expect(prompt).not.toContain('flake-<issue>');
}, 45_000);
