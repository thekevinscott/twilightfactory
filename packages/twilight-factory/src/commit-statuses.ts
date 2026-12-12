import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import * as gh from 'twilight-gh';
import { database, SETTINGS_DIR } from './dirsql.js';

// The commit statuses tf reads on main, one file per commit for dirsql's commit_statuses table (#3396). Derived from
// GitHub and from tf's own writes, so ignored by git.
export const STATUSES_DIR = path.join(SETTINGS_DIR, 'statuses');

// dirsql shows a written file a moment later.
const SHOWS_TRIES = 50;
const SHOWS_EVERY = 100;

const keyOf = (status: gh.CommitStatus) => (Number.isInteger(status.id) ? `${status.id}` : `${status.context}|${status.state}|${status.createdAt}`);

const read = async (file: string): Promise<gh.CommitStatus[]> => {
  try {
    const { statuses } = JSON.parse(await readFile(file, 'utf8')) as { statuses?: gh.CommitStatus[] };
    return Array.isArray(statuses) ? statuses : [];
  } catch {
    return [];
  }
};

const rowOf = (row: Record<string, unknown>): gh.CommitStatus => ({
  id: typeof row.id === 'number' ? row.id : null,
  context: String(row.context),
  state: String(row.state),
  description: typeof row.description === 'string' ? row.description : null,
  url: typeof row.url === 'string' ? row.url : null,
  createdAt: String(row.created_at),
});

const chains = new Map<string, Promise<unknown>>();

// The checkout's store of commit statuses. GitHub never drops a status, so a put adds to what the file holds, and a
// GitHub list that lags tf's own write can't take its mark away (#1706).
export const commitStatuses = (root: string) => {
  const dir = path.join(root, STATUSES_DIR);
  const of = async (sha: string): Promise<gh.CommitStatus[]> =>
    (
      await database(root).query('SELECT id, context, state, description, url, created_at FROM commit_statuses WHERE sha = ? ORDER BY created_at DESC', [sha])
    ).map(rowOf);
  const shows = async (sha: string, count: number) => {
    for (let tries = 0; tries < SHOWS_TRIES; tries += 1) {
      const [row] = await database(root).query('SELECT count(*) AS n FROM commit_statuses WHERE sha = ?', [sha]);
      if (Number(row?.n) >= count) {
        return;
      }
      await sleep(SHOWS_EVERY);
    }
  };
  const write = async (sha: string, statuses: gh.CommitStatus[]) => {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, '.gitignore'), '*\n');
    const file = path.join(dir, `${sha}.json`);
    const known = await read(file);
    const merged = new Map(known.map(status => [keyOf(status), status]));
    for (const status of statuses) {
      merged.set(keyOf(status), status);
    }
    const all = [...merged.values()].toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
    const text = `${JSON.stringify({ sha, statuses: all }, null, 2)}\n`;
    if (known.length > 0 && text === `${JSON.stringify({ sha, statuses: known }, null, 2)}\n`) {
      await shows(sha, all.length);
      return;
    }
    // Renamed into place, so dirsql never reads half a file.
    const temp = `${file}.${process.pid}`;
    await writeFile(temp, text);
    await rename(temp, file);
    await shows(sha, all.length);
  };
  // One write at a time per checkout, so two puts on one commit can't drop each other's statuses.
  const put = (sha: string, statuses: gh.CommitStatus[]): Promise<void> => {
    const next = (chains.get(dir) ?? Promise.resolve()).then(() => write(sha, statuses));
    const settled = next.catch(() => undefined);
    chains.set(dir, settled);
    return next;
  };
  const store: gh.CommitStatusStore & { fixerFiled: (sha: string) => Promise<boolean>; settled: () => Promise<unknown> } = {
    lastTestsMark: async sha => (await of(sha)).find(({ context }) => context === gh.TESTS_STATUS),
    put,
    fixerFiled: async sha => gh.fixerFiledIn(await of(sha)),
    // Once every put so far is on disk and in dirsql.
    settled: () => chains.get(dir) ?? Promise.resolve(),
  };
  return store;
};
