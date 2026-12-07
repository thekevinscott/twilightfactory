import { readFileSync } from "node:fs";
import path from "node:path";
import { DirSQL, type RowEvent } from "dirsql";

const stateOf = (file: string) => {
  try {
    const { state } = JSON.parse(readFileSync(file, "utf8")) as { state?: unknown };
    return [{ state: typeof state === "string" ? state : null }];
  } catch {
    // Caught mid-write; the write's end is another event.
    return [];
  }
};

const POLL_MS = 200;

const completed = (events: RowEvent[]) =>
  events.some(({ action, row }) => (action === "insert" || action === "update") && row?.state === "complete");

// Calls `ended` each time the agent state file turns complete, so tf delivers without waiting for its next tick (#1186).
// Resolves once the watch is live, with what stops it.
export const watchAgentEnds = async (file: string, ended: () => void) => {
  const dir = path.dirname(file);
  const db = new DirSQL({
    root: dir,
    // `.state/` is gitignored.
    noIgnore: true,
    tables: [
      {
        name: "agent",
        ddl: "CREATE TABLE agent (state TEXT)",
        glob: path.basename(file),
        onFile: name => stateOf(path.resolve(dir, name)),
      },
    ],
  });
  try {
    await db.startWatcher();
  } catch (error) {
    db.close();
    throw error;
  }
  // Not db.watch(): its poll waits 200ms on one of libuv's four threads, so a few watches starve every file read (#1209).
  let polling: Promise<void> | undefined;
  const timer = setInterval(() => {
    polling ??= db
      .pollEvents(0)
      .then(events => { if (completed(events)) { ended(); } }, () => undefined)
      .finally(() => { polling = undefined; });
  }, POLL_MS);
  timer.unref();
  return () => {
    clearInterval(timer);
    void (polling ?? Promise.resolve()).then(() => db.close());
  };
};
