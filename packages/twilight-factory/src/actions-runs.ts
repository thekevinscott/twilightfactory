import { readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as gh from 'twilight-gh';
import { database, SETTINGS_DIR } from './dirsql.js';
import { storedJobLogs } from './job-logs.js';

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

// Once its writes drain it calls onWritten, so a read of the copy, such as the system tab's train breaks, refreshes
// without waiting for a machine to run (#2817).
const files = (github: GitHub, repo: string, cwd: string, dir: string, onNew: (run: gh.ActionsRun) => Promise<void>, onWritten: () => void) => {
  let pending = 0;
  const save = async (run: gh.ActionsRun) => {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, '.gitignore'), '*\n');
    const file = path.join(dir, `${run.id}.json`);
    const known = await read(file);
    const temp = `${file}.${process.pid}`;
    await writeFile(temp, `${JSON.stringify(run, null, 2)}\n`);
    await rename(temp, file);
    if (known === undefined) {
      await onNew(run).catch(() => undefined);
    }
  };
  const write = async (run: gh.ActionsRun) => {
    pending += 1;
    try {
      await save(run);
    } finally {
      pending -= 1;
      if (pending === 0) {
        onWritten();
      }
    }
  };
  // A finished run's jobs are read once per attempt: by gh when it sees the run end, else here when tf first sees it
  // finished without them.
  const withJobs = async (run: gh.ActionsRun, fetch = true): Promise<gh.ActionsRun> => {
    if (run.status !== 'completed' || run.jobs !== undefined) {
      return run;
    }
    const known = await read(path.join(dir, `${run.id}.json`));
    if (known?.jobs !== undefined && known.status === 'completed' && known.attempt === run.attempt) {
      return { ...run, jobs: known.jobs };
    }
    if (!fetch) {
      return run;
    }
    return { ...run, jobs: await gh.runJobDetails(github, repo, run.id, storedJobLogs(cwd, github, repo)) };
  };
  return {
    put: async (run: gh.ActionsRun) => write(await withJobs(run)),
    // A failed jobs read leaves the run without jobs, so the next start lists it again. The rate limit stops the
    // back-fill instead, so it waits for the reset. A run that ended in the last hour is left to the watch, which reads
    // its jobs when it first sees it, so they are not read twice; jobs already on disk are kept.
    putListed: async (run: gh.ActionsRun) =>
      write(
        await withJobs(run, !gh.recent(run)).catch((error: unknown) => {
          if (gh.isRateLimit(error)) {
            throw error;
          }
          return run;
        }),
      ),
    // A failed jobs read leaves the run without jobs, so the next start lists it again.
    putQuietly: async (run: gh.ActionsRun) => write(await withJobs(run).catch(() => run)).catch(() => undefined),
  };
};

// On the runs list's GH, which `tf test` shares. Each start first lists the runs newer than the copy, every run on the
// first, and writes them oldest first, so a stop mid-way leaves no gap. The watch's runs wait until then. Then it reads
// the failed runs that ended before tf saw them. After an error each step starts over, after the rate limit's reset or
// ten minutes. Failures stay quiet: the copy is for queries, and nothing in tf waits on it. `onNew` runs after a run's
// first write.
export const syncRuns = (
  events: Pick<gh.GH, 'on'>,
  github: GitHub,
  repo: string,
  cwd: string,
  onNew: (run: gh.ActionsRun) => Promise<void> = async () => undefined,
  onWritten: () => void = () => undefined,
) => {
  const dir = path.join(cwd, RUNS_DIR);
  const { put, putListed, putQuietly } = files(github, repo, cwd, dir, onNew, onWritten);
  let stopped = false;
  let retry: NodeJS.Timeout | undefined;
  let held: Map<number, gh.ActionsRun> | undefined = new Map();
  let queue = Promise.resolve();
  const live = (run: gh.ActionsRun) => {
    if (held) {
      const prior = held.get(run.id);
      held.set(run.id, run.jobs === undefined && prior?.jobs !== undefined && prior.attempt === run.attempt ? { ...run, jobs: prior.jobs } : run);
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
      await putListed(run);
    }
  };
  const later = (again: () => void) => (error: unknown) => {
    if (!stopped) {
      retry = setTimeout(again, gh.isRateLimit(error) ? Math.max(0, error.reset.getTime() - Date.now()) : RETRY_MS);
    }
  };
  // Failed runs older than the copy's first listing, which a later start's listing never reaches (#2913).
  const pastFailed = async () => {
    const known = (id: number) => {
      try {
        return (JSON.parse(readFileSync(path.join(dir, `${id}.json`), 'utf8')) as gh.ActionsRun).jobs !== undefined;
      } catch {
        return false;
      }
    };
    for await (const run of gh.pastFailedRuns(github, repo, known)) {
      if (stopped) {
        return;
      }
      await put(run);
    }
  };
  const fillPast = () => void pastFailed().catch(later(fillPast));
  const start = () =>
    void backfill().then(() => {
      if (stopped) {
        return;
      }
      const waiting = [...(held?.values() ?? [])].toSorted((a, b) => a.id - b.id);
      held = undefined;
      for (const run of waiting) {
        live(run);
      }
      fillPast();
    }, later(start));
  const off = events.on('runs.run', ({ data }) => live(data));
  start();
  return () => {
    stopped = true;
    clearTimeout(retry);
    off();
  };
};

interface StoredRun {
  id: number;
  status: string | null;
  conclusion: string | null;
  created: string | null;
  started: string | null;
  updated: string | null;
  sha: string;
  title: string | null;
  url: string | null;
}

// The newest run of `workflow` on one commit from the copy, or null: the train tick's read of its heads (#3387).
export const storedHeadRun = async (cwd: string, sha: string, workflow: string): Promise<gh.Run | null> => {
  const db = database(cwd);
  await db.ready;
  const [row] = (await db.query(
    'SELECT id, status, conclusion, created, started, ended AS updated, sha, title, url FROM runs WHERE workflow = ? AND sha = ? ORDER BY id DESC LIMIT 1',
    [workflow, sha],
  )) as unknown as StoredRun[];
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    status: row.status ?? '',
    conclusion: row.conclusion ?? '',
    createdAt: row.created ?? '',
    headSha: row.sha,
    displayTitle: row.title ?? '',
    url: row.url ?? '',
    ...(row.started ? { startedAt: row.started } : {}),
    ...(row.updated ? { updatedAt: row.updated } : {}),
  };
};

// The commits of main's passed tests runs from the copy, newest first: a failed commit with a passed one after it no
// longer holds the trains (#3650).
export const storedMainPasses = async (cwd: string): Promise<string[]> => {
  const db = database(cwd);
  await db.ready;
  const rows = (await db.query(
    "SELECT DISTINCT sha FROM runs WHERE workflow = 'tests.yml' AND branch = 'main' AND status = 'completed' AND conclusion = 'success' ORDER BY id DESC LIMIT 20",
  )) as unknown as { sha: string }[];
  return rows.map(({ sha }) => sha);
};
