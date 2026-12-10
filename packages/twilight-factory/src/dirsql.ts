import { mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DirSQL } from 'dirsql';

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

const EMBEDDINGS = fileURLToPath(new URL('../embeddings.dirsql.toml', import.meta.url));

// For dirsql's embeddings plugin, which tf never loads (#2660). A copy, not a link: dirsql's CLI anchors a linked
// config's globs at its target.
const copyEmbeddings = (root: string) => {
  const copy = path.join(root, SETTINGS_DIR, 'embeddings.dirsql.toml');
  const read = (file: string) => {
    try {
      return readFileSync(file, 'utf8');
    } catch {
      return null;
    }
  };
  const wanted = read(EMBEDDINGS);
  if (wanted === null || read(copy) === wanted) {
    return;
  }
  try {
    const temp = `${copy}.${process.pid}`;
    writeFileSync(temp, wanted);
    renameSync(temp, copy);
  } catch {
    // tf never reads it, so a failed copy only costs the plugin's search.
  }
};

// Where the schema's globs start.
const ANCHORS = ['.worktrees', 'agents', '.tf/review', '.tf/runs', path.join(SETTINGS_DIR, 'issues')];

const open = new Map<string, DirSQL>();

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
  copyEmbeddings(key);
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
