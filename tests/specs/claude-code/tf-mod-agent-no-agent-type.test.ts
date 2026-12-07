import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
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

// #1329: in a repository with no tf-worker agent type, Claude Code refuses the spawn with "Agent type 'tf-worker' not
// found", and the pane blamed a hook or permission rule instead.
test('A start with no tf-worker agent type says so', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  mkdirSync(path.join(cwd, '.claude'));
  writeFileSync(path.join(cwd, '.claude/settings.json'), JSON.stringify({ permissions: { defaultMode: 'default', allow: ['Agent', 'Bash(node:*)'] } }));
  const runtime = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  const env = { ...proxyEnv('tf-mod/issue-agent-done', log), GH_TOKEN: 'gho_mod', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', XDG_RUNTIME_DIR: runtime };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd, worker: false });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('\r');
  await expectTerminal(term.getByText('start agent')).toBeVisible({ timeout: 15_000 });
  term.write('a');
  await expectTerminal(term.getByText(/tf: (?:no )?agent on #91/)).toBeVisible({ timeout: 15_000 });
  const refusal = async () => {
    const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env: { ...process.env, ...env }, encoding: 'utf8' });
    return JSON.parse(stdout).issues.find(({ number }: { number: number }) => number === 91)?.refusal;
  };
  await expect.poll(refusal, { timeout: 15_000 }).toMatchObject({ kind: expect.any(String) });
  expect(await refusal()).toMatchObject({ kind: 'no-agent-type' });
  await expectTerminal(term.getByText('tf: no agent on #91: no tf-worker agent type')).toBeVisible();
}, 60_000);
