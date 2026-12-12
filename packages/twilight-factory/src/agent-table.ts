import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { DirSQL, RowEvent } from 'dirsql';
import { worktreesDir } from './agent-worktree.js';
import { closeDatabase, database, onRowChange } from './dirsql.js';

export interface AgentRow {
  // The worktree's directory name under .worktrees/, which is its branch.
  worktree: string;
  kind: 'agent' | 'pr';
  state: string | null;
  pid: number | null;
  // JSON of { kind, text }: why Claude Code refused the last start, until the next one (#1293).
  refusal: string | null;
  // The pid of the mod's session while it asks for the subagent, before the state says working (#2283).
  starting: number | null;
}

type Ended = (row: AgentRow) => void;

const completed = ({ action, row }: RowEvent) => (action === 'insert' || action === 'update') && row?.state === 'complete';

// Ended listeners on the checkout's one watch, shared with the review files and the system tab's store. Closing a table
// drops its listeners, not the watch (#1236).
const watches = new Map<DirSQL, Set<Ended>>();

const listeners = (db: DirSQL) => {
  let ends = watches.get(db);
  if (!ends) {
    const all = new Set<Ended>();
    watches.set(db, all);
    ends = all;
    onRowChange(db, event => {
      if (!completed(event)) {
        return;
      }
      for (const ended of all) {
        ended(event.row as unknown as AgentRow);
      }
    });
  }
  return ends;
};

const open = async (cwd: string) => {
  const dir = await worktreesDir(cwd);
  await mkdir(dir, { recursive: true });
  // The checkout's one instance, shared with settings and reviews (#1214).
  const db = database(path.dirname(dir));
  await db.ready;
  const all = listeners(db);
  const mine = new Set<Ended>();
  return {
    rows: async () => (await db.query('SELECT worktree, kind, state, pid, refusal, starting FROM agents')) as unknown as AgentRow[],
    // Each time an agent's state file turns complete, so tf delivers without waiting for its next tick (#1186).
    onEnd: (ended: Ended) => {
      const listener: Ended = row => ended(row);
      mine.add(listener);
      all.add(listener);
      return () => {
        mine.delete(listener);
        all.delete(listener);
      };
    },
    close: () => {
      for (const listener of mine) {
        all.delete(listener);
      }
      mine.clear();
    },
  };
};

export type AgentTable = Awaited<ReturnType<typeof open>>;

// The loop's one watch over every agent's state file: a watch per file held one of libuv's four threads each, and a
// few of them starved every file read (#1209).
const tables = new Map<string, Promise<AgentTable>>();

export const agentTable = (cwd: string) => {
  let table = tables.get(cwd);
  if (!table) {
    table = open(cwd);
    tables.set(cwd, table);
    table.catch(() => tables.delete(cwd));
  }
  return table;
};

// Drops the listeners added through cwd's table; the table and its watch stay for the life of the process.
export const closeAgentTable = (cwd: string) => {
  void tables.get(cwd)?.then(
    ({ close }) => close(),
    () => undefined,
  );
};

// A paused loop drops the table and the checkout's copy of its files, so its next read opens both afresh (#3669).
export const dropCheckoutCopy = async (cwd: string) => {
  closeAgentTable(cwd);
  tables.delete(cwd);
  closeDatabase(path.dirname(await worktreesDir(cwd)));
};
