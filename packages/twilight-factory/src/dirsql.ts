import { mkdirSync, readlinkSync, realpathSync, renameSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DirSQL, type RowEvent } from 'dirsql';

// Per-checkout settings, kept apart from actions (#959). The folder is gitignored, so they have no history.
export const SETTINGS_DIR = '.twilightfactory';

const SCHEMA = fileURLToPath(new URL('../.dirsql.toml', import.meta.url));

// dirsql anchors a config's globs at the folder it is opened from, and tf runs in any checkout (#1118).
const linkSchema = (root: string) => {
  const link = path.join(root, SETTINGS_DIR, 'dirsql.toml');
  try {
    if (readlinkSync(link) === SCHEMA) {
      return link;
    }
  } catch {
    mkdirSync(path.dirname(link), { recursive: true });
  }
  const temp = `${link}.${process.pid}`;
  symlinkSync(SCHEMA, temp);
  renameSync(temp, link);
  return link;
};

// Where the schema's globs start.
const ANCHORS = [
  '.worktrees',
  'agents',
  '.tf/review',
  path.join(SETTINGS_DIR, 'trains'),
  path.join(SETTINGS_DIR, 'issues'),
  path.join(SETTINGS_DIR, 'pull-requests'),
  path.join(SETTINGS_DIR, 'runs'),
  path.join(SETTINGS_DIR, 'releases'),
];

// Kept on globalThis: Pi's reload imports tf's code afresh, and a second instance opened after Pi draws writes its
// warnings over the screen (#3397).
const OPEN = Symbol.for('twilightfactory.dirsql');
const held = globalThis as { [OPEN]?: Map<string, DirSQL> };
held[OPEN] ??= new Map<string, DirSQL>();
const open = held[OPEN];

// One instance per checkout for the life of the process: each runs a thread, and each watch on one held a libuv
// pool thread, which starved every file read in the loop (#1209, #1214).
export const database = (root: string) => {
  // tf names a checkout both by its cwd and by git's toplevel.
  const key = realpathSync(root);
  const known = open.get(key);
  if (known) {
    return known;
  }
  // The watcher fails on a glob whose folder is missing; git shows no empty folder.
  for (const dir of ANCHORS) {
    mkdirSync(path.join(key, dir), { recursive: true });
  }
  // `.worktrees/` and `.twilightfactory/` are often gitignored.
  const db = new DirSQL({ root: key, config: linkSchema(key), noIgnore: true });
  open.set(key, db);
  db.ready.catch(() => {
    if (open.get(key) === db) {
      open.delete(key);
    }
    db.close();
  });
  return db;
};

// The instance's one watch, shared by every reader of its tables: each watch holds a libuv pool thread, and a fourth
// took the pool's last one and starved the loop's file reads (#1209, #3400). Never stopped: return() on dirsql's stream
// waits for its next event, and each stopped one kept polling (#1227).
const watchers = new Map<DirSQL, Set<(event: RowEvent) => void>>();

export const onRowEvents = (db: DirSQL, listener: (event: RowEvent) => void) => {
  let listeners = watchers.get(db);
  if (!listeners) {
    const all = new Set<(event: RowEvent) => void>();
    watchers.set(db, all);
    listeners = all;
    void (async () => {
      for await (const event of db.watch()) {
        for (const heard of all) {
          heard(event);
        }
      }
    })().catch(() => {
      if (watchers.get(db) === all) {
        watchers.delete(db);
      }
    });
  }
  const all = listeners;
  all.add(listener);
  return () => {
    all.delete(listener);
  };
};
