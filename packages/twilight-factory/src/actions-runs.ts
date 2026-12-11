import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type * as gh from 'twilight-gh';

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

// On the runs list's GH, which `tf test` shares. A failed read is tried again on the next poll, and a failed write on
// the run's next change.
export const syncRuns = (events: Pick<gh.GH, 'on'>, cwd: string) => {
  const write = writer(cwd);
  return events.on('runs.run', ({ data }) => write(data));
};
