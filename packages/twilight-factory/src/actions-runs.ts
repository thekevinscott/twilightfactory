import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as gh from 'twilight-gh';
import { timing } from './config.js';
import { SETTINGS_DIR } from './dirsql.js';

// Every Actions run in the repository, one file each for dirsql's runs tables, beside the issues and pull requests
// (#2688, #2707). Derived from GitHub, so ignored by git.
export const RUNS_DIR = path.join(SETTINGS_DIR, 'runs');

const RETRY_MS = 10 * 60_000;

const FILE = /^\d+\.json$/;

type GitHub = ReturnType<typeof gh.client>;

const read = async (file: string): Promise<gh.ActionsRun | undefined> => {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as gh.ActionsRun;
  } catch {
    return undefined;
  }
};

// Where the listing stops. The back-fill writes oldest first, so every run up to the newest on disk is there, but a
// run without jobs yet is listed again until it has them.
const cursor = async (dir: string): Promise<number | undefined> => {
  const names = await readdir(dir).catch(() => []);
  const runs = (await Promise.all(names.filter(name => FILE.test(name)).map(name => read(path.join(dir, name))))).filter(run => Number.isInteger(run?.id));
  const ids = runs.map(run => run?.id ?? 0);
  const open = runs.filter(run => run?.jobs === undefined).map(run => run?.id ?? 0);
  if (open.length > 0) {
    return Math.min(...open) - 1;
  }
  return ids.length > 0 ? Math.max(...ids) : undefined;
};

const files = (github: GitHub, repo: string, dir: string) => {
  const write = async (run: gh.ActionsRun) => {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, '.gitignore'), '*\n');
    const file = path.join(dir, `${run.id}.json`);
    const temp = `${file}.${process.pid}`;
    await writeFile(temp, `${JSON.stringify(run, null, 2)}\n`);
    await rename(temp, file);
  };
  // A finished run's jobs are read once per attempt, whenever tf first sees it finished without them.
  const withJobs = async (run: gh.ActionsRun): Promise<gh.ActionsRun> => {
    if (run.status !== 'completed') {
      return run;
    }
    const known = await read(path.join(dir, `${run.id}.json`));
    if (known?.jobs !== undefined && known.status === 'completed' && known.attempt === run.attempt) {
      return { ...run, jobs: known.jobs };
    }
    return { ...run, jobs: await gh.runJobDetails(github, repo, run.id) };
  };
  return {
    // A failed jobs read throws, so the back-fill stops below it and starts there again.
    put: async (run: gh.ActionsRun) => write(await withJobs(run)),
    // A failed jobs read leaves the run without jobs, so the next start lists it again.
    putQuietly: async (run: gh.ActionsRun) => write(await withJobs(run).catch(() => run)).catch(() => undefined),
  };
};

// Its own GH, polled at tf's slow interval, whose failures stay quiet: the copy is for queries, and nothing in tf waits
// on it. Each start first lists the runs newer than the copy, every run on the first, and writes them oldest first, so
// a stop mid-way leaves no gap. The watch's runs wait until then. After an error it starts over, after the rate limit's
// reset or ten minutes.
export const syncRuns = (github: GitHub, repo: string, cwd: string) => {
  const dir = path.join(cwd, RUNS_DIR);
  const { put, putQuietly } = files(github, repo, dir);
  let stopped = false;
  let retry: NodeJS.Timeout | undefined;
  let held: Map<number, gh.ActionsRun> | undefined = new Map();
  let queue = Promise.resolve();
  const live = (run: gh.ActionsRun) => {
    if (held) {
      held.set(run.id, run);
      return;
    }
    queue = queue.then(() => putQuietly(run));
  };
  // Each run once, by its first listing.
  const newer = async () => {
    const listed = new Map<number, gh.ActionsRun>();
    const pages = gh.runHistory(github, repo, await cursor(dir));
    for await (const page of pages) {
      if (stopped) {
        break;
      }
      for (const run of page) {
        if (!listed.has(run.id)) {
          listed.set(run.id, run);
        }
      }
    }
    return [...listed.values()].toSorted((a, b) => a.id - b.id);
  };
  const backfill = async () => {
    const runs = await newer();
    for (const run of runs) {
      if (stopped) {
        return;
      }
      await put(run);
    }
  };
  const start = () =>
    void backfill().then(
      () => {
        if (stopped) {
          return;
        }
        const waiting = [...(held?.values() ?? [])].toSorted((a, b) => a.id - b.id);
        held = undefined;
        for (const run of waiting) {
          live(run);
        }
      },
      (error: unknown) => {
        if (!stopped) {
          retry = setTimeout(start, gh.isRateLimit(error) ? Math.max(0, error.reset.getTime() - Date.now()) : RETRY_MS);
        }
      },
    );
  let stopWatch: (() => void) | undefined;
  void timing(cwd).then(({ poll }) => {
    if (stopped) {
      return;
    }
    const events = new gh.GH({ github, repo, interval: poll, onError: () => undefined });
    const off = events.on('runs.run', ({ data }) => live(data));
    stopWatch = () => {
      off();
      void events.stop();
    };
    start();
  });
  return () => {
    stopped = true;
    clearTimeout(retry);
    stopWatch?.();
  };
};
