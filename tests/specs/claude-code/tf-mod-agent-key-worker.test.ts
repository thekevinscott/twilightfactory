import { cpSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

// #1187: the agent a started ran as general-purpose, so it never got tf-worker's brief or its guard.
test("a on an issue's row starts the agent as a tf-worker", async ({ terminal }) => {
  const { log, next } = await proxyRequests();
  const cwd = gitRepo();
  cpSync(path.join(root, '.claude/agents'), path.join(cwd, '.claude/agents'), { recursive: true });
  cpSync(path.join(root, '.claude/hooks'), path.join(cwd, '.claude/hooks'), { recursive: true });
  const env = { ...proxyEnv('claude-code/issue-view', log), GH_TOKEN: 'gho_mod', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('a');
  const request = await next(({ url, body }) => url.includes('/v1/messages') && body.includes('Work on issue #91'));
  expect(request.body).toContain("You are one of twilight factory's (tf's) agents.");
}, 60_000);
