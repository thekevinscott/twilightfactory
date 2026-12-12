/**
 * A session opened before its loop is up still claims and starts agents (#1559). `tf write` exits 2 when no loop
 * answers (#1541), and the mod reads that as allowed; exit 1, the loop refusing, still stops the write.
 */
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

const claims = (log: string, issue: number) =>
  requestLog(log).some(({ method, url, body }) => method === 'POST' && url.endsWith(`/issues/${issue}/labels`) && body.includes('"claim"'));

// A `node` first on PATH whose `tf write` exits with `code` and says `stderr`; every other command runs on Node.
const writeExits = (code: number, stderr: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-write-bin-'));
  const node = path.join(dir, 'node');
  writeFileSync(node, `#!/bin/sh\nif [ "$2" = write ]; then printf '%s\\n' '${stderr}' >&2; exit ${code}; fi\nexec '${process.execPath}' "$@"\n`);
  chmodSync(node, 0o755);
  return `${dir}:${process.env.PATH}`;
};

const pressA = async (code: number, stderr: string, terminal: Parameters<typeof startClaude>[0]) => {
  const { log } = await proxyRequests();
  const env = {
    ...proxyEnv('claude-code/issue-view', log),
    GH_TOKEN: 'gho_mod',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    PATH: writeExits(code, stderr),
  };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await vi.waitFor(() => {
    if (!holdsFocus(term, '#91 Open and in review')()) {
      throw new Error('#91 does not hold the focus');
    }
  });
  term.write('a');
  return { term, log };
};

/** `tf write` exits 2, no loop answering, so the mod goes ahead and labels #91 claim. */
test.skip("a starts and claims an agent when no loop answers the mod's tf write", async ({ terminal }) => {
  const { log } = await pressA(2, 'tf: no loop answers for thekevinscott/twilightfactory', terminal);
  await expect.poll(() => claims(log, 91), { timeout: 15_000 }).toBe(true);
}, 60_000);

/** `tf write` exits 1, the loop refusing because another session is active, so the pane says no agent and #91 is not claimed. */
test.skip("a starts no agent when the loop refuses the mod's tf write", async ({ terminal }) => {
  const { term, log } = await pressA(1, 'tf: read-only: session 1 is active', terminal);
  await expectTerminal(term.getByText(/tf: no agent on #91/)).toBeVisible({ timeout: 15_000 });
  expect(claims(log, 91)).toBe(false);
}, 60_000);
