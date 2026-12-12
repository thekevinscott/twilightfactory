/** The x key closes an issue and the pull request that closes it (#1057). */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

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

// The session tf's loop lets write, as `tf active` reports it, or none while no loop answers.
const activeSession = (cwd: string, env: Record<string, string>) => {
  const active = spawnSync(cli[0], [...cli.slice(1), 'active', '--json'], { cwd, env: { ...process.env, ...env }, encoding: 'utf8' });
  return active.status === 0 ? String(JSON.parse(active.stdout).session ?? '') : '';
};

const closes = (log: string, part: string) =>
  requestLog(log).some(({ method, url, body }) => method === 'PATCH' && url.endsWith(part) && body.includes('"closed"'));

/** Pull request #92 closes #91, so closing only the issue would leave its pull request open to land (#1057). */
test.skip('x on an issue row closes the issue and the pull request that closes it, and the bar names the key', async ({ terminal }) => {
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

/**
 * With tf's loop answering, x asks it for the close write first, so the writes go through tf (#1062). The loop is the
 * one startClaude starts for the repository: a second `tf run` of the spec's own fought it for the socket and the port,
 * and timed the close out on a loaded runner (#3037).
 */
test.skip("x closes the issue and its pull request while tf's loop runs", async ({ terminal }) => {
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
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => activeSession(cwd, env), { timeout: 15_000 }).toMatch(/^\d+$/);
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('x');
  await expect.poll(() => closes(log, '/pulls/92'), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => closes(log, '/issues/91'), { timeout: 15_000 }).toBe(true);
}, 60_000);
