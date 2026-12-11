import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as gh from 'twilight-gh';
import { SETTINGS_DIR } from './dirsql.js';

// A copy of GitHub's pull requests for dirsql to index (#2694). No machine reads it, so a lost or stale file changes
// nothing. Pull requests are taken as never edited: tf reads only newer ones, and one an event says changed.
const PULL_REQUESTS_DIR = path.join(SETTINGS_DIR, 'pull-requests');

const FILE = /^(?<number>\d+)\.json$/;

export const pullRequestFiles = (
  events: Pick<gh.GH, 'on'>,
  github: ReturnType<typeof gh.client>,
  repo: string,
  cwd: string,
  onError: (error: unknown) => void,
) => {
  const dir = path.join(cwd, PULL_REQUESTS_DIR);
  const fileOf = (number: number) => path.join(dir, `${number}.json`);
  const read = (number: number): gh.PullRequestRecord | undefined => {
    try {
      return JSON.parse(readFileSync(fileOf(number), 'utf8'));
    } catch {
      return undefined;
    }
  };
  const newest = () => {
    try {
      return Math.max(0, ...readdirSync(dir).map(name => Number(FILE.exec(name)?.groups?.number ?? 0)));
    } catch {
      return 0;
    }
  };
  // Renamed into place, so dirsql never reads half a file.
  const write = (record: gh.PullRequestRecord) => {
    mkdirSync(dir, { recursive: true });
    const temp = `${fileOf(record.number)}.${process.pid}`;
    writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`);
    renameSync(temp, fileOf(record.number));
  };

  let stopped = false;
  let running = false;
  let again = false;
  // Nothing is written until every page is read, oldest first, so a failed back-fill leaves no gap below the newest.
  const catchUp = async (): Promise<void> => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    again = false;
    try {
      const records = await gh.pullRequestRecords(github, repo, newest());
      for (const record of records.reverse()) {
        if (!stopped) {
          write(record);
        }
      }
    } catch (error) {
      onError(error);
    } finally {
      running = false;
    }
    if (again && !stopped) {
      return catchUp();
    }
  };
  const refresh = async (number: number) => {
    try {
      const record = await gh.pullRequestRecord(github, repo, number);
      if (record && !stopped) {
        write(record);
      }
    } catch (error) {
      onError(error);
    }
  };
  // Only a pull request already on file: a newer one is the catch-up's.
  const changed = (number: number, stale: (file: gh.PullRequestRecord) => boolean) => {
    const file = read(number);
    if (file && stale(file)) {
      void refresh(number);
    }
  };

  void catchUp();
  const stops = [
    events.on('pull_request.opened', ({ data }) => (data.number > newest() ? void catchUp() : undefined)),
    events.on('pull_request.edited', ({ data }) => changed(data.number, () => true)),
    events.on('pull_request.closed', ({ data }) => changed(data.number, file => file.state === 'open')),
    events.on('pull_request.reviewed', ({ data }) => changed(data.number, () => true)),
    events.on('pull_request_head.pushed', ({ data }) => changed(data.number, file => file.headSha !== data.headSha)),
    events.on('issue_comment.created', ({ data }) => {
      const file = read(data.issue);
      if (!file || file.comments.some(known => known.kind === 'comment' && known.id === data.id)) {
        return;
      }
      const { id, author, body, url, createdAt } = data;
      try {
        write({ ...file, comments: [...file.comments, { id, kind: 'comment', author, body, url, createdAt }] });
      } catch (error) {
        onError(error);
      }
    }),
  ];
  return () => {
    stopped = true;
    for (const stop of stops) {
      stop();
    }
  };
};
