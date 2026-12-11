import { readFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as gh from 'twilight-gh';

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

// Once its queue drains it calls onWritten, so a read of the copy, such as the system tab's train breaks, refreshes
// without waiting for a machine to run (#2817).
const writer = (cwd: string, onNew: (run: gh.ActionsRun) => Promise<void>, onWritten: () => void) => {
  const dir = path.join(cwd, RUNS_DIR);
  let queue = Promise.resolve();
  let pending = 0;
  const write = async (run: gh.ActionsRun) => {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, '.gitignore'), '*\n');
    const file = path.join(dir, `${run.id}.json`);
    const known = await read(file);
    const text = `${JSON.stringify(merged(run, known), null, 2)}\n`;
    const temp = `${file}.${process.pid}`;
    await writeFile(temp, text);
    await rename(temp, file);
    if (known === undefined) {
      await onNew(run);
    }
  };
  return (run: gh.ActionsRun) => {
    pending += 1;
    queue = queue
      .then(() => write(run))
      .catch(() => undefined)
      .then(() => {
        pending -= 1;
        if (pending === 0) {
          onWritten();
        }
      });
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

// On the runs list's GH, which `tf test` shares. A failed read is tried again on the next poll, and a failed write on
// the run's next change. `onNew` runs after a run's first write.
export const syncRuns = (
  events: Pick<gh.GH, 'on'>,
  github: ReturnType<typeof gh.client>,
  repo: string,
  cwd: string,
  onNew: (run: gh.ActionsRun) => Promise<void> = async () => undefined,
  onWritten: () => void = () => undefined,
) => {
  const write = writer(cwd, onNew, onWritten);
  const off = events.on('runs.run', ({ data }) => write(data));
  const offBackfill = backfill(github, repo, cwd, write);
  return () => {
    off();
    offBackfill();
  };
};
