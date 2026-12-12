import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as gh from 'twilight-gh';
import { database, SETTINGS_DIR } from './dirsql.js';

// A copy of GitHub's pull requests for dirsql to index (#2694). The pull request tick learns from it which pull
// requests closed (#3388), and the pull-request and train machines are to read the open ones (#3386), so it is read
// again as soon as GitHub's open list changes (#3403).
export const PULL_REQUESTS_DIR = path.join(SETTINGS_DIR, 'pull-requests');

const FILE = /^\d+\.json$/;

// The newest update on file, so a restart reads only pull requests changed since. An open one kept before records held
// files reads them all again, so its diff fills (#3402).
const newest = (dir: string): Date | undefined => {
  try {
    const records = readdirSync(dir)
      .filter(name => FILE.test(name))
      .map(name => JSON.parse(readFileSync(path.join(dir, name), 'utf8')) as gh.PullRequestRecord);
    if (records.some(record => record.state === 'open' && !Array.isArray(record.files))) {
      return undefined;
    }
    const times = records.map(record => Date.parse(record.updatedAt)).filter(time => !Number.isNaN(time));
    return times.length > 0 ? new Date(Math.max(...times)) : undefined;
  } catch {
    return undefined;
  }
};

// Its own GH, quiet on errors: a failed read only leaves the copy stale until the next poll, and is no notice for the
// pane. Fixture-less specs would otherwise show one on every start.
// `interval` is how often it checks the open list; `onWritten` hears each file once it is in place, so a machine that
// reads the copy reruns on what it now says.
export const pullRequestFiles = (
  github: ReturnType<typeof gh.client>,
  repo: string,
  cwd: string,
  { interval, onWritten = () => undefined }: { interval?: number; onWritten?: (record: gh.PullRequestRecord) => void } = {},
) => {
  const dir = path.join(cwd, PULL_REQUESTS_DIR);
  const from = newest(dir);
  const events = new gh.GH({
    github,
    repo,
    onError: () => undefined,
    ...(interval ? { interval } : {}),
    ...(from ? { since: { pull_request_record: from } } : {}),
  });
  // Renamed into place, so dirsql never reads half a file.
  const stop = events.on('pull_request_record.changed', ({ data }) => {
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${data.number}.json`);
    const temp = `${file}.${process.pid}`;
    writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`);
    renameSync(temp, file);
    onWritten(data);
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

// A pull request's diff from tf's copy of the pull requests, each file's header and patch as `git diff` prints them
// (#3402). Empty until the copy holds it.
export const storedDiff = async (cwd: string, pullRequest: number) => {
  const db = database(cwd);
  await db.ready;
  const files = await db.query('SELECT path, additions, deletions, patch FROM pull_request_files WHERE pull_request = ? ORDER BY path', [pullRequest]);
  return {
    diff: files.flatMap(({ path: name, patch }) =>
      [`diff --git a/${String(name)} b/${String(name)}`].concat((typeof patch === 'string' ? patch : 'Binary or too large to show').split('\n')),
    ),
    additions: files.reduce((sum, { additions }) => sum + Number(additions ?? 0), 0),
    deletions: files.reduce((sum, { deletions }) => sum + Number(deletions ?? 0), 0),
  };
};
