/**
 * A scheduled agent writes its findings to .state/issues/, and tf files them, since agents never call GitHub (#1120).
 */
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { fileReportedIssues } from '../../../../packages/twilight-factory/src/reported-issues.ts';
import { fakeGitHub, repo } from './fakes.ts';

const RUN = 'https://example.com/runs/7';

const worktree = (files: Record<string, string>) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-reported-'));
  mkdirSync(path.join(dir, '.state/issues'), { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(path.join(dir, '.state/issues', name), text);
  }
  return dir;
};

const openIssue = { number: 3, title: 'Help text is stale', html_url: 'https://example.com/issues/3', labels: [] };

const setup = () =>
  fakeGitHub(({ method, url }) => {
    if (method === 'GET' && new URL(url).pathname === '/repos/owner/name/issues') {
      return [openIssue];
    }
    if (method === 'POST') {
      return { number: 40, html_url: 'https://example.com/issues/40' };
    }
    return {};
  });

const created = (requests: ReturnType<typeof setup>['requests']) =>
  requests.filter(({ method }) => method === 'POST').map(({ url, body }) => ({ path: new URL(url).pathname, body }));

/** Each markdown file becomes one issue: the first line is the title, the rest the body. The run link lets Kevin trace an issue to the run that found it. */
test('It files each issue an agent reports, with its label and a link back to the run', async () => {
  const github = setup();
  const dir = worktree({
    'slow-start.md': '# Start takes ten seconds\n\n`tf` waits on the network before it draws.\n',
    'typo.md': 'A typo in the README\n\nIt says "teh".\n',
  });
  await fileReportedIssues(github.github, repo, dir, { label: 'qa', run: RUN });
  expect(created(github.requests)).toEqual([
    {
      path: '/repos/owner/name/issues',
      body: { title: 'Start takes ten seconds', body: `\`tf\` waits on the network before it draws.\n\nReported by ${RUN}`, labels: ['qa'] },
    },
    { path: '/repos/owner/name/issues', body: { title: 'A typo in the README', body: `It says "teh".\n\nReported by ${RUN}`, labels: ['qa'] } },
  ]);
});

/** A scheduled agent can find the same problem every run. Matching on title keeps it from filing a duplicate of an open issue. */
test('It skips a reported issue whose title matches an open issue', async () => {
  const github = setup();
  const dir = worktree({ 'stale.md': '# Help text is stale\n\nAgain.\n' });
  await fileReportedIssues(github.github, repo, dir, { label: 'qa', run: RUN });
  expect(created(github.requests)).toEqual([]);
});

/** Reports are deleted after filing, so a restarted step or the next tick can't file them again. */
test('It removes each report once it is filed or skipped, so the next run files nothing twice', async () => {
  const github = setup();
  const dir = worktree({ 'stale.md': '# Help text is stale\n', 'new.md': '# Something new\n\nBody.\n' });
  await fileReportedIssues(github.github, repo, dir, { label: 'qa', run: RUN });
  expect(existsSync(path.join(dir, '.state/issues/stale.md'))).toBe(false);
  expect(existsSync(path.join(dir, '.state/issues/new.md'))).toBe(false);
});

/** An agent with no findings may not write the folder at all. That is not an error, and tf makes no GitHub call. */
test('It files nothing when the agent reports nothing', async () => {
  const github = setup();
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-reported-'));
  await fileReportedIssues(github.github, repo, dir, { label: 'qa', run: RUN });
  expect(github.requests).toEqual([]);
});
