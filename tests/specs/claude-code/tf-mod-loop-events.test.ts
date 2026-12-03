import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The refresh clock is ten minutes, so only the loop's journal can make the pane show the merge (#670). The journal is
// a pipe: the stub journalctl prints what the spec writes to it once the spec writes it.
test("The pane refreshes when tf's loop says GitHub changed, not on its clock", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const journal = path.join(mkdtempSync(path.join(tmpdir(), 'tf-journal-')), 'journal');
  execFileSync('mkfifo', [journal]);
  const env = { ...proxyEnv('pr-pane/fading', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: journal, TF_REFRESH_MS: '600000' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#41 Merges second/)).toBeVisible({ timeout: 15_000 });
  proxyEnv('pr-pane/fading-merged', log);
  await writeFile(journal, 'changed: issues\n');
  await expectTerminal(term.getByText(/✅ +#41 Merges second/)).toBeVisible({ timeout: 10_000 });
}, 40_000);

// The claim only has new work after a merge, and a merge changes the open issue list (#741). So the mod runs
// `tf spec-reviews` once at session start and then on the loop's journal, never on its clock.
test("The mod runs `tf spec-reviews` when tf's loop says GitHub changed, not on its clock", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const journal = path.join(mkdtempSync(path.join(tmpdir(), 'tf-journal-')), 'journal');
  execFileSync('mkfifo', [journal]);
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: journal, TF_REFRESH_MS: '500' };
  startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  const github = () => requestLog(log).filter(({ url }) => url.includes('api.github.com'));
  const claims = () => github().filter(({ body }) => String(body).includes('MergedPullRequests')).length;
  await expect.poll(claims, { timeout: 15_000 }).toBe(1);
  // Several refreshes on the clock, each of which reads GitHub.
  const before = github().length;
  await expect.poll(() => github().length - before, { timeout: 15_000 }).toBeGreaterThan(20);
  expect(claims()).toBe(1);
  await writeFile(journal, 'changed: issues\n');
  await expect.poll(claims, { timeout: 10_000 }).toBe(2);
}, 60_000);
