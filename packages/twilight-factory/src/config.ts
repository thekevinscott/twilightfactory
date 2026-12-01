import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { z } from "zod";

export const CONFIG_FILE = ".twilightfactory.toml";

const schema = (zod: typeof z) =>
  zod.strictObject({
    poll_ms: zod.number().int().positive().optional(),
    refresh_ms: zod.number().int().positive().optional(),
    // The review bar's maximum: unreviewed lines that fill it.
    review_chunk_size: zod.number().int().positive().default(1000),
    // A shell command run at the repo root each time tf fast-forwards main, e.g. to rebuild tf itself.
    after_pull: zod.string().optional(),
    // How long tf waits after a passing run on main before testing again, and how often it forces a measured run.
    interval_ms: zod.number().optional(),
    measured_interval_ms: zod.number().optional(),
  });

export type Config = z.infer<ReturnType<typeof schema>>;

const fail = (reason: string) => new Error(`${CONFIG_FILE}: ${reason}`);

const read = async (file: string): Promise<string | undefined> => {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") { return undefined; }
    throw error;
  }
};

// Parsers load lazily so the config never slows startup (#274).
export const loadConfig = async (cwd: string): Promise<Config> => {
  const { stdout } = await promisify(execFile)("git", ["rev-parse", "--show-toplevel"], { cwd });
  const text = await read(path.join(stdout.trim(), CONFIG_FILE));
  const { parse, TomlError } = await import("smol-toml");
  let table: unknown;
  try {
    table = parse(text ?? "");
  } catch (error) {
    throw error instanceof TomlError ? fail(`not valid TOML at line ${error.line}`) : error;
  }
  const result = schema((await import("zod")).z).safeParse(table);
  if (result.success) { return result.data; }
  const [issue] = result.error.issues;
  if (issue?.code === "unrecognized_keys") {
    throw fail(`unknown key ${issue.keys.map(key => [...issue.path, key].join(".")).join(", ")}`);
  }
  throw fail(`${issue?.path.join(".")}: ${issue?.message}`);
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
