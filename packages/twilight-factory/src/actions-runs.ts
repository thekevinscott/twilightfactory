import { readFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as gh from 'twilight-gh';
import { timing } from './config.js';

// Every Actions run gh hears of, one file each for dirsql's runs tables (#2688). Derived from GitHub, so ignored by git.
export const RUNS_DIR = path.join('.tf', 'runs');

const read = async (file: string): Promise<gh.ActionsRun | undefined> => {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as gh.ActionsRun;
  } catch {
    return undefined;
  }
};

// gh reads a run's jobs only when it sees it end, so a later change to the same attempt keeps the jobs already written.
const merged = (run: gh.ActionsRun, known: gh.ActionsRun | undefined): gh.ActionsRun =>
  run.jobs === undefined && run.status === 'completed' && known?.jobs !== undefined && known.attempt === run.attempt ? { ...run, jobs: known.jobs } : run;

const writer = (cwd: string) => {
  const dir = path.join(cwd, RUNS_DIR);
  let queue = Promise.resolve();
  const write = async (run: gh.ActionsRun) => {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, '.gitignore'), '*\n');
    const file = path.join(dir, `${run.id}.json`);
    const text = `${JSON.stringify(merged(run, await read(file)), null, 2)}\n`;
    const temp = `${file}.${process.pid}`;
    await writeFile(temp, text);
    await rename(temp, file);
  };
  return (run: gh.ActionsRun) => {
    queue = queue.then(() => write(run)).catch(() => undefined);
  };
};

const RETRY_MS = 10 * 60_000;

// Once per start, the failing tests of failed runs that ended before tf saw them, skipping any whose jobs are on disk
// (#2913). After an error it starts over, after the rate limit's reset or ten minutes.
const backfill = (github: ReturnType<typeof gh.client>, repo: string, cwd: string, write: (run: gh.ActionsRun) => void) => {
  let stopped = false;
  let retry: NodeJS.Timeout | undefined;
  const known = (id: number) => {
    try {
      return (JSON.parse(readFileSync(path.join(cwd, RUNS_DIR, `${id}.json`), 'utf8')) as gh.ActionsRun).jobs !== undefined;
    } catch {
      return false;
    }
  };
  const fill = async () => {
    for await (const run of gh.pastFailedRuns(github, repo, known)) {
      if (stopped) {
        return;
      }
      write(run);
    }
  };
  const start = () =>
    void fill().catch((error: unknown) => {
      if (!stopped) {
        retry = setTimeout(start, gh.isRateLimit(error) ? Math.max(0, error.reset.getTime() - Date.now()) : RETRY_MS);
      }
    });
  start();
  return () => {
    stopped = true;
    clearTimeout(retry);
  };
};

// A GH of its own, polled at tf's slow interval, whose failures stay quiet: the copy is for queries, and nothing in tf
// waits on it. A failed read is tried again on the next poll, and a failed write on the run's next change.
export const syncRuns = (github: ReturnType<typeof gh.client>, repo: string, cwd: string) => {
  let stop: (() => void) | undefined;
  let stopped = false;
  void timing(cwd).then(({ poll }) => {
    if (stopped) {
      return;
    }
    const events = new gh.GH({ github, repo, interval: poll, onError: () => undefined });
    const write = writer(cwd);
    const off = events.on('runs.run', ({ data }) => write(data));
    const offBackfill = Date.now() > 0 ? () => undefined : backfill(github, repo, cwd, write);
    stop = () => {
      off();
      offBackfill();
      void events.stop();
    };
  });
  return () => {
    stopped = true;
    stop?.();
  };
};
