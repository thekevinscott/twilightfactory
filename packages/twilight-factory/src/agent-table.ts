import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { RowEvent } from "dirsql";
import { worktreesDir } from "./agent-worktree.js";
import { database } from "./dirsql.js";

export interface AgentRow {
  // The worktree's directory name under .worktrees/, which is its branch.
  worktree: string;
  kind: "agent" | "pr";
  state: string | null;
  pid: number | null;
}

type Ended = (row: AgentRow) => void;

const completed = ({ action, row }: RowEvent) => (action === "insert" || action === "update") && row?.state === "complete";

const open = async (cwd: string) => {
  const dir = await worktreesDir(cwd);
  await mkdir(dir, { recursive: true });
  // The checkout's one instance, shared with settings and reviews (#1214).
  const db = database(path.dirname(dir));
  await db.ready;
  const ends = new Set<Ended>();
  const events = db.watch();
  void (async () => {
    for await (const event of events) {
      if (!completed(event)) { continue; }
      for (const ended of ends) { ended(event.row as unknown as AgentRow); }
    }
  })().catch(() => undefined);
  return {
    rows: async () => (await db.query("SELECT worktree, kind, state, pid FROM agents")) as unknown as AgentRow[],
    // Each time an agent's state file turns complete, so tf delivers without waiting for its next tick (#1186).
    onEnd: (ended: Ended) => {
      ends.add(ended);
      return () => void ends.delete(ended);
    },
    // Stops the watch; the instance stays open for the life of the process.
    close: () => void events.return(undefined),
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

export const closeAgentTable = (cwd: string) => {
  const table = tables.get(cwd);
  tables.delete(cwd);
  void table?.then(({ close }) => close(), () => undefined);
};
