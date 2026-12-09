import { readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import * as gh from 'twilight-gh';
import type { GitHub } from './implementors/action.js';

// Relative to the agent's worktree. One markdown file per finding: its first line is the title, the rest the body.
export const REPORTED_ISSUES_DIR = '.state/issues';

export const parseReport = (text: string) => {
  const [first = '', ...rest] = text.trim().split('\n');
  return { title: first.replace(/^#+\s*/, '').trim(), body: rest.join('\n').trim() };
};

// Agents never call GitHub, so tf files what a scheduled agent reports once it finishes (#1120). Each report is removed
// once handled, and a title that matches an open issue is skipped, so a later run never files it twice.
export const fileReportedIssues = async (github: GitHub, repo: string, dir: string, { label, run }: { label: string; run: string }) => {
  const reports = path.join(dir, REPORTED_ISSUES_DIR);
  const names = (await readdir(reports).catch(() => [] as string[])).filter(name => name.endsWith('.md')).toSorted();
  if (names.length === 0) {
    return;
  }
  const open = new Set((await gh.openIssues(github, repo)).map(({ title }) => title.trim()));
  for (const name of names) {
    const file = path.join(reports, name);
    const { title, body } = parseReport(await readFile(file, 'utf8'));
    if (title !== '' && !open.has(title)) {
      await gh.createIssue(github, repo, { title, body: [body, `Reported by ${run}`].filter(Boolean).join('\n\n'), labels: [label] });
      open.add(title);
    }
    await rm(file);
  }
};
