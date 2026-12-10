import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type * as gh from 'twilight-gh';
import { SETTINGS_DIR } from './dirsql.js';

// A copy of GitHub's issues for dirsql to index (#2659). No machine reads it, so a lost or stale file changes nothing.
const ISSUES_DIR = path.join(SETTINGS_DIR, 'issues');

interface IssueFile {
  number: number;
  title?: string;
  body?: string;
  state?: string;
  labels?: string[];
  author?: string;
  url?: string;
  comments: gh.IssueComment[];
}

export const issueFiles = (events: Pick<gh.GH, 'on'>, cwd: string, onError: (error: unknown) => void) => {
  const dir = path.join(cwd, ISSUES_DIR);
  const fileOf = (number: number) => path.join(dir, `${number}.json`);
  const read = (number: number): IssueFile | undefined => {
    try {
      return JSON.parse(readFileSync(fileOf(number), 'utf8'));
    } catch {
      return undefined;
    }
  };
  // Renamed into place, so dirsql never reads half a file.
  const write = (file: IssueFile) => {
    try {
      mkdirSync(dir, { recursive: true });
      const temp = `${fileOf(file.number)}.${process.pid}`;
      writeFileSync(temp, `${JSON.stringify(file, null, 2)}\n`);
      renameSync(temp, fileOf(file.number));
    } catch (error) {
      onError(error);
    }
  };
  const stops = [
    events.on('issues', ({ data }) => {
      const { number, title, body, state, labels, author, url } = data;
      write({ number, title, body, state, labels, author, url, comments: read(number)?.comments ?? [] });
    }),
    // Pull requests' comments come too; only an issue already on file keeps them.
    events.on('issue_comment.created', ({ data }) => {
      const file = read(data.issue);
      if (!file || file.comments.some(({ id }) => id === data.id)) {
        return;
      }
      write({ ...file, comments: [...file.comments, data] });
    }),
  ];
  return () => {
    for (const stop of stops) {
      stop();
    }
  };
};
