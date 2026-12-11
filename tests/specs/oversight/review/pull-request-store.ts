import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// tf's store copy of a pull request, as its loop writes it from GitHub (#2694). The review site reads only this (#3276).
export const storePullRequest = (cwd: string, number: number, { title, body }: { title: string; body: string }) => {
  const dir = path.join(cwd, '.twilightfactory', 'pull-requests');
  mkdirSync(dir, { recursive: true });
  const record = {
    number,
    title,
    body,
    url: `https://github.com/thekevinscott/twilightfactory/pull/${number}`,
    author: 'thekevinbot',
    head: `issue-${number}`,
    base: 'main',
    headSha: `sha${number}`,
    state: 'merged',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-02T00:00:00Z',
    mergedAt: '2026-12-02T00:00:00Z',
    mergeCommit: null,
    fixes: [],
    comments: [],
  };
  writeFileSync(path.join(dir, `${number}.json`), `${JSON.stringify(record, null, 2)}\n`);
};
