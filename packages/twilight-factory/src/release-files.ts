import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DirSQL } from 'dirsql';
import * as gh from 'twilight-gh';
import { database, SETTINGS_DIR } from './dirsql.js';

// A copy of GitHub's releases for dirsql (#3397). The release check reads the latest one from it.
export const RELEASES_DIR = path.join(SETTINGS_DIR, 'releases');

const file = (cwd: string) => path.join(cwd, RELEASES_DIR, 'releases.json');

// One watch per checkout, never stopped: a stopped dirsql stream kept polling (#1227), and each watch holds a libuv
// pool thread (#1214).
const watched = new Map<DirSQL, Set<() => void>>();

const listeners = (db: DirSQL) => {
  const known = watched.get(db);
  if (known) {
    return known;
  }
  const all = new Set<() => void>();
  watched.set(db, all);
  void (async () => {
    for await (const { table } of db.watch()) {
      if (table === 'releases' || table === 'releases_copied') {
        for (const changed of all) {
          changed();
        }
      }
    }
  })().catch(() => {
    if (watched.get(db) === all) {
      watched.delete(db);
    }
  });
  return all;
};

// Its own GH, quiet on errors: a failed read leaves the copy as it was until the next poll. `changed` hears each new
// copy once dirsql holds it.
export const releaseFiles = (github: ReturnType<typeof gh.client>, repo: string, cwd: string, changed: () => void) => {
  const events = new gh.GH({ github, repo, onError: () => undefined });
  const stop = events.on('releases.changed', ({ data }) => {
    const target = file(cwd);
    mkdirSync(path.dirname(target), { recursive: true });
    // Renamed into place, so dirsql never reads half a file.
    const temp = `${target}.${process.pid}`;
    writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`);
    renameSync(temp, target);
  });
  const all = listeners(database(cwd));
  const listener = () => changed();
  all.add(listener);
  return () => {
    all.delete(listener);
    stop();
    void events.stop();
  };
};

// The latest release's tag, null when the repository has none. Throws until the loop has copied the releases once, as
// a failed read of GitHub did, so no release is offered on a guess.
export const latestReleaseTag = async (cwd: string): Promise<string | null> => {
  const db = database(cwd);
  await db.ready;
  const [copied] = await db.query('SELECT 1 FROM releases_copied');
  if (copied === undefined) {
    throw new Error("tf has not copied GitHub's releases yet");
  }
  const [latest] = await db.query('SELECT tag FROM releases WHERE draft = 0 AND prerelease = 0 ORDER BY created_at DESC, id DESC LIMIT 1');
  return typeof latest?.tag === 'string' ? latest.tag : null;
};
