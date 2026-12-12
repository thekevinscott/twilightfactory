import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as gh from 'twilight-gh';
import { database, SETTINGS_DIR } from './dirsql.js';

// A copy of the repository's rulesets for dirsql, which the train tick reads (#3398). One file, so a ruleset GitHub
// deleted leaves it too, and so a repository with none still shows that it was read.
const RULESETS_FILE = path.join(SETTINGS_DIR, 'rulesets.json');

type GitHub = ReturnType<typeof gh.client>;

// Renamed into place, so dirsql never reads half a file.
export const writeRulesets = (cwd: string, rulesets: gh.Ruleset[]) => {
  const file = path.join(cwd, RULESETS_FILE);
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}`;
  writeFileSync(temp, `${JSON.stringify(rulesets, null, 2)}\n`);
  renameSync(temp, file);
};

const copies = new Map<string, () => void>();

// Keeps the copy current while trains run, polling every `interval`. Its own GH, quiet on errors: a failed poll only
// leaves the copy stale until the next one. The call that starts it gets a promise of its first poll, ended either way.
export const copyRulesets = (cwd: string, github: GitHub, repo: string, interval: number): Promise<void> | undefined => {
  if (copies.has(cwd)) {
    return undefined;
  }
  const { promise: polled, resolve } = Promise.withResolvers<void>();
  const events = new gh.GH({ github, repo, interval, onError: () => resolve() });
  const stop = events.on('rulesets.changed', ({ data }) => {
    writeRulesets(cwd, data);
    resolve();
  });
  copies.set(cwd, () => {
    stop();
    void events.stop();
  });
  return polled;
};

export const stopCopyingRulesets = (cwd: string) => {
  copies.get(cwd)?.();
  copies.delete(cwd);
};

const parsed = (value: unknown) => (typeof value === 'string' ? (JSON.parse(value) as unknown) : undefined);

// The rulesets on file, or undefined before the first copy lands.
export const storedRulesets = async (cwd: string): Promise<gh.Ruleset[] | undefined> => {
  const db = database(cwd);
  await db.ready;
  const [copied] = await db.query('SELECT 1 FROM ruleset_copies');
  if (copied === undefined) {
    return undefined;
  }
  const rows = await db.query('SELECT id, name, target, source_type, enforcement, conditions, bypass_actors, rules FROM rulesets');
  return rows.map(row => {
    const ruleset: gh.Ruleset = { id: Number(row.id), name: String(row.name), enforcement: String(row.enforcement) };
    if (row.target !== null) {
      ruleset.target = String(row.target);
    }
    if (row.source_type !== null) {
      ruleset.source_type = String(row.source_type);
    }
    if (row.conditions !== null) {
      ruleset.conditions = parsed(row.conditions) as gh.Ruleset['conditions'];
    }
    if (row.bypass_actors !== null) {
      ruleset.bypass_actors = parsed(row.bypass_actors) as unknown[];
    }
    if (row.rules !== null) {
      ruleset.rules = parsed(row.rules) as gh.RulesetRule[];
    }
    return ruleset;
  });
};
