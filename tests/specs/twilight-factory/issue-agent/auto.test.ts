import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

type Term = Awaited<ReturnType<typeof startTf>>['term'];

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/issue-agent/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const start = async (terminal: Parameters<typeof startTf>[0], token: string, config?: string) => {
  const requests = await proxyRequests();
  const cwd = gitRepo();
  if (config !== undefined) { writeFileSync(path.join(cwd, '.twilightfactory.toml'), config); }
  const { term } = await startTf(terminal, {
    fixture: 'issue-agent/auto',
    log: requests.log,
    cwd,
    env: { GH_TOKEN: token, PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200', XDG_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), 'tf-config-')) },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#91\s+●/)).toBeVisible({ timeout: 15_000 });
  return { term, requests, cwd };
};

const reversed = (term: Term, value: string) => {
  const [cell] = term.getByText(value).cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's reverse-video flag
  return cell !== undefined && term._getCharAt(cell.row, cell.col).reverse;
};

// Two issue rows, then the status row, which is the top stop.
const toStatus = (term: Term) => {
  for (let i = 0; i < 3; i += 1) { term.keyUp(); }
};

test('The status menu turns auto mode on, saves it in .twilightfactory.toml, and keeps the file\'s other lines', async ({ terminal }) => {
  const { term, cwd } = await start(terminal, 'gho_auto_toggle', '# kept\nreview_chunk_size = 500\n');
  toStatus(term);
  await expect.poll(() => reversed(term, 'tests running')).toBe(true);
  term.keyEnter();
  await expectTerminal(term.getByText('auto agents: off')).toBeVisible();
  term.keyDown();
  term.keyDown();
  term.keyEnter();
  const file = path.join(cwd, '.twilightfactory.toml');
  await expect.poll(() => readFileSync(file, 'utf8')).toMatch(/auto = true/);
  const saved = readFileSync(file, 'utf8');
  expect(saved).toContain('# kept\nreview_chunk_size = 500\n');
  expect(saved).toMatch(/\[agents\]\nauto = true\n/);
  toStatus(term);
  await expect.poll(() => reversed(term, 'tests running')).toBe(true);
  term.keyEnter();
  await expectTerminal(term.getByText('auto agents: on')).toBeVisible();
}, 45_000);
