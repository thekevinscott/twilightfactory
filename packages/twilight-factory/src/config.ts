import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { z } from 'zod';

export const CONFIG_FILE = '.twilightfactory.toml';
// Gitignored, for values of one machine, e.g. the review server's host (#1401).
export const LOCAL_CONFIG_FILE = '.twilightfactory.local.toml';

const schema = (zod: typeof z) =>
  zod.object({
    poll_ms: zod.number().int().positive().optional(),
    refresh_ms: zod.number().int().positive().optional(),
    // How often tf polls each GitHub input of its machines; a change reruns only the machines that read it (#448).
    watch_ms: zod.number().int().positive().optional(),
    // A shell command run at the repo root each time tf fast-forwards main, e.g. to rebuild tf itself.
    after_pull: zod.string().optional(),
    // "train" lands pull requests through the train branch and its one pull request; "main", the default, one by one (#1798).
    merge: zod.enum(['main', 'train']).optional(),
    // A shell command run in each agent worktree tf creates, before the agent starts, e.g. to install dependencies (#1265).
    worktree_setup: zod.string().optional(),
    // GitHub logins asked to review a pull request whose commits change a package.json; nothing waits on them (#2774).
    package_reviewers: zod.array(zod.string()).optional(),
    // Passed through to Vite's `server` options for the review site, e.g. `host` (#1401).
    review: zod.object({ server: zod.record(zod.string(), zod.unknown()).optional() }).optional(),
  });

export type Config = z.infer<ReturnType<typeof schema>> & { warning?: string };

const fail = (reason: string, file = CONFIG_FILE) => new Error(`${file}: ${reason}`);

const read = async (file: string): Promise<string | undefined> => {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
};

type Table = Record<string, unknown>;
const isTable = (value: unknown): value is Table => typeof value === 'object' && value !== null && !Array.isArray(value);

const merge = (base: Table, over: Table): Table =>
  Object.fromEntries([
    ...Object.entries(base),
    ...Object.entries(over).map(([key, value]) => {
      const under = base[key];
      return [key, isTable(under) && isTable(value) ? merge(under, value) : value];
    }),
  ]);

// Parsers load lazily so the config never slows startup (#274).
// Unknown keys only warn: a tf started before a PR added a key must still apply the keys it knows (#401).
export const loadConfig = async (cwd: string): Promise<Config> => {
  const { stdout } = await promisify(execFile)('git', ['rev-parse', '--show-toplevel'], { cwd });
  const root = stdout.trim();
  const { parse, TomlError } = await import('smol-toml');
  const tableOf = async (file: string): Promise<Table> => {
    try {
      return parse((await read(path.join(root, file))) ?? '');
    } catch (error) {
      throw error instanceof TomlError ? fail(`not valid TOML at line ${error.line}`, file) : error;
    }
  };
  const shared = await tableOf(CONFIG_FILE);
  const local = await tableOf(LOCAL_CONFIG_FILE);
  const table = merge(shared, local);
  const known = schema((await import('zod')).z);
  const result = known.safeParse(table);
  if (!result.success) {
    const [issue] = result.error.issues;
    throw fail(`${issue?.path.join('.')}: ${issue?.message}`);
  }
  const warning = (
    [
      [CONFIG_FILE, shared],
      [LOCAL_CONFIG_FILE, local],
    ] as const
  )
    .map(([file, keys]) => [file, Object.keys(keys).filter(key => !(key in known.shape))] as const)
    .filter(([, unknown]) => unknown.length > 0)
    .map(([file, unknown]) => `${file}: unknown key ${unknown.join(', ')}`)
    .join('; ');
  return warning ? { ...result.data, warning } : result.data;
};

const MINUTE = 60 * 1000;
// An unchanged read answers 304, which costs no rate limit, so the watch can run often.
const WATCH = 5 * 1000;

// The env vars let specs run in milliseconds. A broken config shows in the status; until it is fixed, tf keeps the defaults.
export const timing = async (cwd: string) => {
  const config = await loadConfig(cwd).catch(() => undefined);
  return {
    poll: Number(process.env.TF_POLL_MS) || config?.poll_ms || MINUTE,
    refresh: Number(process.env.TF_REFRESH_MS) || config?.refresh_ms || MINUTE,
    watch: Number(process.env.TF_WATCH_MS) || config?.watch_ms || WATCH,
  };
};
