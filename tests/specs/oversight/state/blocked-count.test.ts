/**
 * GitHub's count of open blockers on an issue decides whether the pane marks it blocked, read from tf's loop as the mod does
 * (#2165, #2378). GitHub keeps counting a closed blocker in its total, so only the open count may mark a row.
 */
import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const ISSUES = 'api.github.com/repos/thekevinscott/twilightfactory/issues.json';

// The epics fixture, with #90 blocked by one open issue and #122 by one that has closed.
const withBlockers = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-blocked-count-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/pr-pane/epics', import.meta.url)), dir, { recursive: true });
  const file = path.join(dir, ISSUES);
  const summary = (open: number) => ({ issue_dependencies_summary: { blocked_by: open, total_blocked_by: 1, blocking: 0, total_blocking: 0 } });
  const issues: { number: number }[] = JSON.parse(readFileSync(file, 'utf8'));
  for (const issue of issues) {
    const counts = { 90: summary(1), 122: summary(0) }[issue.number];
    if (counts) {
      Object.assign(issue, counts);
    }
  }
  writeFileSync(file, JSON.stringify(issues));
  return dir;
};

/** #90 has one open blocker and is marked blocked. #122's only blocker closed, so it is not, and neither is #120, with none. */
test.skip('The pane marks an issue blocked only while GitHub counts an open blocker on it', async () => {
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(withBlockers()), GH_TOKEN: 'gho_blocked_count' });
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'pane', '--json'], { cwd, env, encoding: 'utf8' });
  const issues: { number: number; blocked?: boolean; subIssues?: { number: number; blocked?: boolean }[] }[] = JSON.parse(stdout).state.issues;
  const rows = [...issues, ...issues.flatMap(({ subIssues = [] }) => subIssues)];
  const blocked = (number: number) => rows.find(row => row.number === number)?.blocked ?? false;
  expect({ 90: blocked(90), 120: blocked(120), 122: blocked(122) }).toEqual({ 90: true, 120: false, 122: false });
}, 60_000);
