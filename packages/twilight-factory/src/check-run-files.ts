import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as gh from 'twilight-gh';
import { database, SETTINGS_DIR } from './dirsql.js';

// The check runs on each running CI run's head commit, one file per commit for dirsql's check_runs table, which a tests
// run's progress is read from (#3395). Derived from GitHub, so ignored by git.
export const CHECK_RUNS_DIR = path.join(SETTINGS_DIR, 'check-runs');

export const checkRunFiles = (events: Pick<gh.GH, 'on'>, cwd: string, onError: (error: unknown) => void) => {
  const dir = path.join(cwd, CHECK_RUNS_DIR);
  return events.on('runs.check_runs', ({ data }) => {
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, '.gitignore'), '*\n');
      const file = path.join(dir, `${data.sha}.json`);
      // Renamed into place, so dirsql never reads half a file.
      const temp = `${file}.${process.pid}`;
      writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`);
      renameSync(temp, file);
    } catch (error) {
      onError(error);
    }
  });
};

// A running tests run's progress on its head commit, from the copy; undefined while the copy holds no progress check.
// Only the loop calls it (#1474).
export const storedProgress = async (cwd: string, sha: string): Promise<gh.TestsProgress | undefined> => {
  const db = database(cwd);
  await db.ready;
  const rows = await db.query('SELECT name, title, summary FROM check_runs WHERE sha = ? ORDER BY id', [sha]);
  return gh.progressOf(
    rows.map(row => ({ name: String(row.name ?? ''), output: { title: row.title as string | null, summary: row.summary as string | null } })),
  );
};
