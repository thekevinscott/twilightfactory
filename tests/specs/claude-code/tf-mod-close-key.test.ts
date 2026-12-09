/** The x key closes an issue and the pull request that closes it (#1057). */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { afterEach, expect } from 'vitest';
import { startClaude, stubBin } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its row in reverse video. Read cell by cell, as getByText's columns run one right on #91's row (#1011).
const ringedText = (term: ReturnType<typeof startClaude>, row: number) =>
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  Array.from({ length: 160 }, (_, col) => term._getCharAt(row, col))
    .filter(cell => cell.reverse)
    .map(cell => cell.data)
    .join('')
    .trim();
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => Array.from({ length: 40 }, (_, row) => ringedText(term, row)).includes(text);

const closes = (log: string, part: string) =>
  requestLog(log).some(({ method, url, body }) => method === 'PATCH' && url.endsWith(part) && body.includes('"closed"'));

const loops: ChildProcess[] = [];
afterEach(() => {
  for (const child of loops.splice(0)) {
    child.kill('SIGKILL');
  }
});

/** Pull request #92 closes #91, so closing only the issue would leave its pull request open to land (#1057). */
test('x on an issue row closes the issue and the pull request that closes it, and the bar names the key', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('claude-code/issue-view-open-pr', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  await expectTerminal(term.getByText('x close')).toBeVisible();
  term.write('x');
  await expect.poll(() => closes(log, '/pulls/92'), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => closes(log, '/issues/91'), { timeout: 15_000 }).toBe(true);
}, 60_000);

/** With tf's loop answering, x asks it for the close write first, so the writes go through tf (#1062). */
test("x closes the issue and its pull request while tf's loop runs", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  writeFileSync(systemd, '');
  const env = {
    ...proxyEnv('claude-code/issue-view-open-pr', log),
    GH_TOKEN: 'gho_mod',
    TF_SYSTEMD_LOG: systemd,
    XDG_RUNTIME_DIR: mkdtempSync(path.join(tmpdir(), 'tf-runtime-')),
  };
  const loopEnv = { ...process.env, ...env, PATH: `${stubBin()}:${process.env.PATH}` };
  loops.push(spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env: loopEnv, stdio: 'ignore' }));
  await expect.poll(() => spawnSync(cli[0], [...cli.slice(1), 'active', '--json'], { cwd, env: loopEnv }).status, { timeout: 15_000 }).toBe(0);
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('x');
  await expect.poll(() => closes(log, '/pulls/92'), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => closes(log, '/issues/91'), { timeout: 15_000 }).toBe(true);
}, 60_000);
