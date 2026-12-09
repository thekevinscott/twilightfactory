/** The issue view shows the issue's agent and opens its session (#592). */
import { mkdirSync, writeFileSync } from 'node:fs';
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

/**
 * The fake model starts a background agent described as `issue #91`, and every later request, the agent's and main's,
 * runs a command that waits a minute, so the agent is still running while the spec looks at it (#592).
 */
test("It shows the issue's agent in the issue view and opens its session on Enter", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  mkdirSync(path.join(cwd, '.claude'));
  writeFileSync(path.join(cwd, '.claude/settings.json'), JSON.stringify({ permissions: { defaultMode: 'default', allow: ['Agent', 'Bash(node:*)'] } }));
  // No title request, which would take the fixture's first answer.
  const env = { ...proxyEnv('tf-mod/issue-agent', log), GH_TOKEN: 'gho_mod', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.submit('start an agent on 91');
  await expectTerminal(term.getByText('Backgrounded agent')).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('\r');
  await expectTerminal(term.getByText('agent · running')).toBeVisible({ timeout: 15_000 });
  // An agent already at work leaves nothing to start, so the ring opens on the agent's row (#938).
  await expect.poll(holdsFocus(term, 'agent · running')).toBe(true);
  expect(term.getByText('start agent').cells).toEqual([]);
  term.write('\r');
  await expectTerminal(term.getByText('Message @general-purpose')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('Work on issue #91.')).toBeVisible();
});
