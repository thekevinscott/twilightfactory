/** Pi's and its extensions' changelogs stay hidden in tf's screen after an upgrade (#159). */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

// An agent dir that last saw old versions of Pi and pi-subagents. Collapsed, Pi's changelog fits on screen.
const upgradedAgentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-changelog-'));
  writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ lastChangelogVersion: '1.0.0', collapseChangelog: true }));
  mkdirSync(path.join(dir, 'pi-subagents'));
  writeFileSync(path.join(dir, 'pi-subagents/last-seen-version.json'), JSON.stringify({ version: '0.1.0' }));
  return dir;
};

const lastSeenSubagents = (agentDir: string) => JSON.parse(readFileSync(path.join(agentDir, 'pi-subagents/last-seen-version.json'), 'utf8')).version;

/** tf still records the new versions as seen, so the changelog never lands on the chat, even on the first start after an update. */
test.skip("It doesn't show changelogs after Pi or an extension updates", async ({ terminal }) => {
  const agentDir = upgradedAgentDir();
  const { term } = await startTf(terminal, { fixture: 'state/tests-due', env: { GH_TOKEN: 'gho_changelog', PI_CODING_AGENT_DIR: agentDir } });
  await expectTerminal(term.getByText('claude-opus-5-5')).toBeVisible();
  await expect.poll(() => lastSeenSubagents(agentDir)).not.toEqual('0.1.0');
  term.write('changelog-check');
  await expectTerminal(term.getByText('changelog-check')).toBeVisible();
  await expectTerminal(term.getByText('Updated to v')).notToBeVisible();
  await expectTerminal(term.getByText('pi-subagents updated from')).notToBeVisible();
});
