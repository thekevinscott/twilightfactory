import * as gh from 'twilight-gh';
import { database } from './dirsql.js';

// A run's failed jobs' annotations from tf's copy of the run, by job name (#3394). gh writes them as the run ends.
export const runAnnotations = async (cwd: string, runId: number): Promise<Map<string, string[]>> => {
  const rows = (await database(cwd).query('SELECT name, message FROM run_annotations WHERE run = ? ORDER BY rowid', [runId])) as {
    name: string | null;
    message: string;
  }[];
  const found = new Map<string, string[]>();
  for (const { name, message } of rows) {
    found.set(name ?? '', [...(found.get(name ?? '') ?? []), message]);
  }
  return found;
};

// Whether a cancelled run's jobs hit their timeout, from the same copy.
export const storeTimedOut =
  (cwd: string): gh.TimedOut =>
  async runId => {
    const rows = await database(cwd).query(
      "SELECT 1 FROM run_annotations a JOIN run_jobs j ON j.run = a.run AND j.id = a.job WHERE a.run = ? AND j.conclusion = 'cancelled' AND a.message LIKE ? LIMIT 1",
      [runId, `${gh.TIMEOUT_ANNOTATION}%`],
    );
    return rows.length > 0;
  };
