import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

export const CONFIG_FILE = ".twilightfactory.toml";

// zod cost about 20ms of every start for six keys (#274).
const isPositiveInt = (value: unknown) => Number.isInteger(value) && (value as number) > 0;
const isNumber = (value: unknown) => typeof value === "number" && !Number.isNaN(value);
const keys = {
  poll_ms: [isPositiveInt, "a positive whole number"],
  refresh_ms: [isPositiveInt, "a positive whole number"],
  // The review bar's maximum: unreviewed lines that fill it.
  review_chunk_size: [isPositiveInt, "a positive whole number"],
  // A shell command run at the repo root each time tf fast-forwards main, e.g. to rebuild tf itself.
  after_pull: [(value: unknown) => typeof value === "string", "a string"],
  // How long tf waits after a passing run on main before testing again, and how often it forces a measured run.
  interval_ms: [isNumber, "a number"],
  measured_interval_ms: [isNumber, "a number"],
} as const;

export interface Config {
  poll_ms?: number;
  refresh_ms?: number;
  review_chunk_size: number;
  after_pull?: string;
  interval_ms?: number;
  measured_interval_ms?: number;
  warning?: string;
}

const fail = (reason: string) => new Error(`${CONFIG_FILE}: ${reason}`);

const read = async (file: string): Promise<string | undefined> => {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") { return undefined; }
    throw error;
  }
};

// The TOML parser loads lazily so the config never slows startup (#274).
// Unknown keys only warn: a tf started before a PR added a key must still apply the keys it knows (#401).
export const loadConfig = async (cwd: string): Promise<Config> => {
  const { stdout } = await promisify(execFile)("git", ["rev-parse", "--show-toplevel"], { cwd });
  const text = await read(path.join(stdout.trim(), CONFIG_FILE));
  const { parse, TomlError } = await import("smol-toml");
  let table: Record<string, unknown>;
  try {
    table = parse(text ?? "");
  } catch (error) {
    throw error instanceof TomlError ? fail(`not valid TOML at line ${error.line}`) : error;
  }
  for (const [key, [valid, expected]] of Object.entries(keys)) {
    if (key in table && !valid(table[key])) { throw fail(`${key}: expected ${expected}`); }
  }
  const config = { review_chunk_size: 1000, ...Object.fromEntries(Object.entries(table).filter(([key]) => key in keys)) } as Config;
  const unknown = Object.keys(table).filter(key => !(key in keys));
  return unknown.length > 0 ? { ...config, warning: `${CONFIG_FILE}: unknown key ${unknown.join(", ")}` } : config;
};

export const intervals = (config: Config) => ({ interval: config.interval_ms, measuredInterval: config.measured_interval_ms });

const MINUTE = 60 * 1000;

// The env vars let specs run in milliseconds. A broken config shows in the status; until it is fixed, tf keeps the defaults.
export const timing = async (cwd: string) => {
  const config = await loadConfig(cwd).catch(() => undefined);
  return {
    poll: Number(process.env.TF_POLL_MS) || config?.poll_ms || MINUTE,
    refresh: Number(process.env.TF_REFRESH_MS) || config?.refresh_ms || MINUTE,
  };
};
