/**
 * The mod registers the tf-worker agent type itself, so issue agents start in a repository with no .claude/agents
 * (#1485).
 */
import { cpSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

const startOn91 = async (terminal: Parameters<typeof startClaude>[0], modDir: string) => {
  const { log, next } = await proxyRequests();
  const env = { ...proxyEnv('claude-code/issue-view', log), GH_TOKEN: 'gho_mod', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  return { term: startClaude(terminal, { mod: modDir, env, cols: 160, cwd: gitRepo() }), next };
};

/**
 * The mod's worker.ts spelled $.plugin in a way Claude Code refuses, so the mod didn't load, and no agent started once the
 * repository's own .claude/agents/tf-worker.md was gone (#1485).
 */
test.skip("a starts an issue agent of the mod's registered type in a repository with no .claude/agents", async ({ terminal }) => {
  const { term, next } = await startOn91(terminal, mod);
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('a');
  await expectTerminal(term.getByText(/tf: (?:no )?agent on #91/)).toBeVisible({ timeout: 15_000 });
  expect(term.getByText('tf: no agent on #91').cells.length, 'the pane says no agent started').toBe(0);
  const request = await next(({ url, body }) => url.includes('/v1/messages') && body.includes('Work on issue #91'));
  expect(request.body).toContain("You are one of twilight factory's (tf's) agents.");
}, 60_000);

// The mod's copy has no brief to register, and the loop's CLI is the real one beside it.
const modWithoutBrief = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-mod-no-brief-'));
  cpSync(mod, path.join(dir, 'mod'), { recursive: true });
  rmSync(path.join(dir, 'mod/worker/tf-worker.md'));
  symlinkSync(path.join(mod, '../dist'), path.join(dir, 'dist'));
  return path.join(dir, 'mod');
};

/**
 * With the brief removed from the mod's copy, registration fails. The pane must say so with a fixed reason, not fail
 * silently.
 */
test.skip('a failed registration of the tf-worker type shows in the pane', async ({ terminal }) => {
  const { term } = await startOn91(terminal, modWithoutBrief());
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('a');
  await expectTerminal(term.getByText("tf: no agent on #91: couldn't register tf-worker")).toBeVisible({ timeout: 15_000 });
}, 60_000);
