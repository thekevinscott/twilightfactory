/** New issues reach the pane through a cheap ETag watch on the issue list, not the slow full refresh (#441). */
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

const ISSUES = 'api.github.com/repos/thekevinscott/twilightfactory/issues';

// pr-pane/many, with an ETag on the issue list so the proxy answers an unchanged read with 304, as GitHub does.
const fixture = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-issue-watch-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/pr-pane/many', import.meta.url)), dir, { recursive: true });
  writeFileSync(path.join(dir, `${ISSUES}.headers.json`), JSON.stringify({ etag: '"issues-1"' }));
  return dir;
};

// The proxy reads fixtures on each request, so rewriting the list is GitHub gaining an issue.
const fileIssue = (dir: string, number: number) => {
  const file = path.join(dir, `${ISSUES}.json`);
  const issues = JSON.parse(readFileSync(file, 'utf8'));
  const issue = {
    ...issues[0],
    number,
    node_id: `I_node${number}`,
    title: `Open issue ${number}`,
    html_url: `https://github.com/thekevinscott/twilightfactory/issues/${number}`,
  };
  writeFileSync(file, JSON.stringify([issue, ...issues]));
  writeFileSync(path.join(dir, `${ISSUES}.headers.json`), JSON.stringify({ etag: '"issues-2"' }));
};

/**
 * The refresh stays at its default of a minute, past the test timeout, so only the watch can show the new issue
 * (#441).
 */
test.skip('A newly filed issue shows in the pane within seconds, not at the next refresh', async ({ terminal }) => {
  const dir = fixture();
  const { term } = await startTf(terminal, { fixture: dir, env: { GH_TOKEN: 'gho_issue_watch' }, cols: 100, rows: 30 });
  await expectTerminal(term.getByText(/#112\s+●/)).toBeVisible({ timeout: 15_000 });
  fileIssue(dir, 113);
  await expectTerminal(term.getByText(/#113\s+●/)).toBeVisible({ timeout: 15_000 });
}, 40_000);
