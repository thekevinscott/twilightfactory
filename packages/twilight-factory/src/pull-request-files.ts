import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as gh from 'twilight-gh';
import { SETTINGS_DIR } from './dirsql.js';

// A copy of GitHub's pull requests for dirsql to index (#2694). The pull request tick learns from it which pull
// requests closed (#3388), so a stale file delays stopping their agents until the next poll.
export const PULL_REQUESTS_DIR = path.join(SETTINGS_DIR, 'pull-requests');

const FILE = /^\d+\.json$/;

// The newest update on file, so a restart reads only pull requests changed since.
const newest = (dir: string): Date | undefined => {
  try {
    const times = readdirSync(dir)
      .filter(name => FILE.test(name))
      .map(name => Date.parse((JSON.parse(readFileSync(path.join(dir, name), 'utf8')) as gh.PullRequestRecord).updatedAt))
      .filter(time => !Number.isNaN(time));
    return times.length > 0 ? new Date(Math.max(...times)) : undefined;
  } catch {
    return undefined;
  }
};

// Its own GH, quiet on errors: a failed read only leaves the copy stale until the next poll, and is no notice for the
// pane. Fixture-less specs would otherwise show one on every start.
export const pullRequestFiles = (github: ReturnType<typeof gh.client>, repo: string, cwd: string) => {
  const dir = path.join(cwd, PULL_REQUESTS_DIR);
  const from = newest(dir);
  const events = new gh.GH({ github, repo, onError: () => undefined, ...(from ? { since: { pull_request_record: from } } : {}) });
  // Renamed into place, so dirsql never reads half a file.
  const stop = events.on('pull_request_record.changed', ({ data }) => {
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${data.number}.json`);
    const temp = `${file}.${process.pid}`;
    writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`);
    renameSync(temp, file);
  });
  return {
    stop: () => {
      stop();
      void events.stop();
    },
    // The system tab reads the open ones from the copy, so a change to the open list reads it again (#3390).
    refresh: () => events.poll('pull_request_record.changed'),
  };
};
