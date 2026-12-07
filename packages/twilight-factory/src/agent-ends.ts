import { readFileSync } from "node:fs";
import path from "node:path";
import { DirSQL } from "dirsql";

const stateOf = (file: string) => {
  try {
    const { state } = JSON.parse(readFileSync(file, "utf8")) as { state?: unknown };
    return [{ state: typeof state === "string" ? state : null }];
  } catch {
    // Caught mid-write; the write's end is another event.
    return [];
  }
};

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
  const events = db.watch();
  void (async () => {
    for await (const { action, row } of events) {
      if ((action === "insert" || action === "update") && row?.state === "complete") { ended(); }
    }
  })()
    .catch(() => undefined)
    .finally(() => db.close());
  return () => void events.return(undefined);
};
