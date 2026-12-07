import { realpathSync } from "node:fs";
import path from "node:path";
import type { DirSQL, RowEvent } from "dirsql";
import { database } from "./dirsql.js";

const POLL_MS = 200;

interface Checkout {
  db: DirSQL;
  ends: Map<string, Set<() => void>>;
  timer?: NodeJS.Timeout;
}

const checkouts = new Map<string, Checkout>();

const completed = ({ action, row }: RowEvent) =>
  (action === "insert" || action === "update") && row?.state === "complete" && typeof row.file === "string";

// Not db.watch(): its poll waits 200ms on one of libuv's four threads (#1209).
const poll = (checkout: Checkout) => {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) { return; }
    busy = true;
    const events = await checkout.db.pollEvents(0).catch(() => []);
    busy = false;
    for (const event of events) {
      if (!completed(event)) { continue; }
      const ends = checkout.ends.get(path.resolve(event.row?.file as string)) ?? [];
      for (const ended of ends) { ended(); }
    }
  }, POLL_MS);
  timer.unref();
  return timer;
};

// Calls `ended` each time the agent state file turns complete, so tf delivers without waiting for its next tick (#1186).
// Resolves once the watch is live, with what stops it. The file is <checkout>/.worktrees/<name>/.state/<kind>/agent.json.
export const watchAgentEnds = async (file: string, ended: () => void) => {
  const root = path.resolve(file, "../../../../..");
  // Rows name the file from the instance's root, which is real.
  const real = realpathSync(root);
  const db = database(real);
  await db.startWatcher();
  let checkout = checkouts.get(real);
  // The checkout's instance is opened again after one that failed to start.
  if (checkout?.db !== db) {
    clearInterval(checkout?.timer);
    checkout = { db, ends: checkout?.ends ?? new Map() };
    checkouts.set(real, checkout);
  }
  const key = path.join(real, path.relative(root, file));
  const ends = checkout.ends.get(key) ?? new Set();
  checkout.ends.set(key, ends);
  ends.add(ended);
  checkout.timer ??= poll(checkout);
  return () => {
    ends.delete(ended);
    if (ends.size === 0 && checkout.ends.get(key) === ends) { checkout.ends.delete(key); }
    if (checkout.ends.size === 0) {
      clearInterval(checkout.timer);
      checkout.timer = undefined;
    }
  };
};
