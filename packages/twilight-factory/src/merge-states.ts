import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type * as gh from 'twilight-gh';
import { database, onRowChange, SETTINGS_DIR } from './dirsql.js';

// The open pull requests' merge states from gh's last poll, for dirsql to index (#3400).
const FILE = path.join(SETTINGS_DIR, 'merge-states.json');
const TABLES = new Set(['merge_states', 'merge_state_reads']);

export interface StoredMergeStates {
  conflicting: Set<number>;
  blocked: Set<number>;
}

// Rewritten only when a state changed, and renamed into place so dirsql never reads half a file.
export const mergeStateFiles = (events: Pick<gh.GH, 'on'>, cwd: string, onError: (error: unknown) => void) =>
  events.on('merge_states.read', ({ data }) => {
    const file = path.join(cwd, FILE);
    const states = JSON.stringify(data.pullRequests.toSorted((a, b) => a.number - b.number));
    try {
      const known = JSON.parse(readFileSync(file, 'utf8')) as { pullRequests?: unknown };
      if (JSON.stringify(known.pullRequests) === states) {
        return;
      }
    } catch {
      // None on file yet.
    }
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}`;
      writeFileSync(temp, `${JSON.stringify({ readAt: new Date().toISOString(), pullRequests: JSON.parse(states) }, null, 2)}\n`);
      renameSync(temp, file);
    } catch (error) {
      onError(error);
    }
  });

// Undefined until gh has read them once, so a machine doesn't take a pull request it knows nothing of as clean. A state
// read for another head than the one in `heads` counts as neither: it predates a push (#3572).
export const storedMergeStates = async (cwd: string, heads: Map<number, string>): Promise<StoredMergeStates | undefined> => {
  const db = database(cwd);
  if ((await db.query('SELECT 1 FROM merge_state_reads')).length === 0) {
    return;
  }
  const rows = (await db.query('SELECT number, head, mergeable, merge_state_status FROM merge_states')) as {
    number: number;
    head: string | null;
    mergeable: string | null;
    merge_state_status: string | null;
  }[];
  const stale = ({ number, head }: (typeof rows)[number]) => head !== null && heads.has(Number(number)) && heads.get(Number(number)) !== head;
  const current = rows.filter(row => !stale(row));
  const where = (keep: (row: (typeof rows)[number]) => boolean) => new Set(current.filter(keep).map(({ number }) => Number(number)));
  return { conflicting: where(({ mergeable }) => mergeable === 'CONFLICTING'), blocked: where(({ merge_state_status }) => merge_state_status === 'BLOCKED') };
};

// Each time the copy changes, once dirsql has indexed it, so a machine reads the new states.
export const onMergeStates = (cwd: string, changed: () => void) =>
  onRowChange(database(cwd), ({ table }) => {
    if (table !== null && TABLES.has(table)) {
      changed();
    }
  });
