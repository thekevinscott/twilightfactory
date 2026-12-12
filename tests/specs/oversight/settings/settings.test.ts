/** tf leaves Pi's settings file alone on start (#354). */
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

/**
 * Pi rewrites settings.json in place, so a write on start can hand a parallel Pi a truncated file. The file's content and mtime stay
 * as they were (#354).
 */
test.skip("It doesn't write Pi's settings file when it starts", async ({ terminal }) => {
  const agentDir = mkdtempSync(path.join(tmpdir(), 'tf-settings-'));
  const settingsFile = path.join(agentDir, 'settings.json');
  writeFileSync(settingsFile, '{}\n');
  const before = statSync(settingsFile).mtimeMs;
  const { term } = await startTf(terminal, { fixture: 'state/tests-due', env: { GH_TOKEN: 'gho_settings', PI_CODING_AGENT_DIR: agentDir } });
  await expectTerminal(term.getByText('claude-opus-5-5')).toBeVisible();
  term.write('settings-check');
  await expectTerminal(term.getByText('settings-check')).toBeVisible();
  expect(readFileSync(settingsFile, 'utf8')).toEqual('{}\n');
  expect(statSync(settingsFile).mtimeMs).toEqual(before);
});
