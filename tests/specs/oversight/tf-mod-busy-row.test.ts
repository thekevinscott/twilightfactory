/** The x key marks an issue row as busy before tf's loop answers (#1070). */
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

// Claude Code's dark theme, drawn in truecolor.
const WARNING = 'ffc107';

type Term = ReturnType<typeof startClaude>;

// The focus ring draws its row in reverse video. Read cell by cell, as getByText's columns run one right on #91's row (#1011).
const ringedText = (term: Term, row: number) =>
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  Array.from({ length: 160 }, (_, col) => term._getCharAt(row, col))
    .filter(cell => cell.reverse)
    .map(cell => cell.data)
    .join('')
    .trim();
const holdsFocus = (term: Term, text: string) => () => Array.from({ length: 40 }, (_, row) => ringedText(term, row)).includes(text);

// The row's dot: the first dot glyph left of its text. getByText's columns run one right on #91's row (#1011).
const dot = (term: Term, text: string) => () => {
  const [cell] = term.getByText(text).cells;
  if (cell === undefined) {
    return { data: undefined, fg: undefined };
  }
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  const found = Array.from({ length: cell.col }, (_, col) => term._getCharAt(cell.row, col)).find(({ data }) => /[●◯◐◓◑◒]/.test(data));
  return { data: found?.data, fg: found?.fg };
};

const closes = (log: string, part: string) =>
  requestLog(log).some(({ method, url, body }) => method === 'PATCH' && url.endsWith(part) && body.includes('"closed"'));

const loops: ChildProcess[] = [];
afterEach(() => {
  for (const child of loops.splice(0)) {
    child.kill('SIGKILL');
  }
});

/**
 * x waits on tf's loop before it closes anything; a stopped loop holds it there, so the row must already show the
 * close is under way (#1070).
 */
test.skip("x marks the row at once, before tf's loop answers, and the mark clears once the close lands", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  writeFileSync(systemd, '');
  const env = {
    ...proxyEnv('claude-code/issue-view-open-pr', log),
    GH_TOKEN: 'gho_mod',
    COLORTERM: 'truecolor',
    TF_SPIN_FRAME: '0',
    TF_SYSTEMD_LOG: systemd,
    XDG_RUNTIME_DIR: mkdtempSync(path.join(tmpdir(), 'tf-runtime-')),
  };
  const loopEnv = { ...process.env, ...env, PATH: `${stubBin()}:${process.env.PATH}` };
  const loop = spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env: loopEnv, stdio: 'ignore' });
  loops.push(loop);
  await expect.poll(() => spawnSync(cli[0], [...cli.slice(1), 'active', '--json'], { cwd, env: loopEnv }).status, { timeout: 15_000 }).toBe(0);
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  loop.kill('SIGSTOP');
  term.write('x');
  await expect.poll(dot(term, '#91 Open and in review'), { timeout: 5000 }).toEqual({ data: '◐', fg: WARNING });
  expect(closes(log, '/issues/91')).toBe(false);
  loop.kill('SIGCONT');
  await expect.poll(() => closes(log, '/issues/91'), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => dot(term, '#91 Open and in review')().fg, { timeout: 15_000 }).not.toBe(WARNING);
}, 60_000);
