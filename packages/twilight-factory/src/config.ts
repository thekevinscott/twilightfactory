import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { z } from "zod";

export const CONFIG_FILE = ".twilightfactory.toml";

const schema = (zod: typeof z) =>
  zod.object({
    poll_ms: zod.number().int().positive().optional(),
    refresh_ms: zod.number().int().positive().optional(),
    // How often tf polls each GitHub input of its machines; a change reruns only the machines that read it (#448).
    watch_ms: zod.number().int().positive().optional(),
    // The review bar's maximum: unreviewed lines that fill it.
    review_chunk_size: zod.number().int().positive().default(1000),
    // A shell command run at the repo root each time tf fast-forwards main, e.g. to rebuild tf itself.
    after_pull: zod.string().optional(),
    // How long tf waits after a passing run on main before testing again, and how often it forces a measured run.
    interval_ms: zod.number().optional(),
    measured_interval_ms: zod.number().optional(),
  });

export type Config = z.infer<ReturnType<typeof schema>> & { warning?: string };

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
  const known = schema((await import("zod")).z);
  const result = known.safeParse(table);
  if (!result.success) {
    const [issue] = result.error.issues;
    throw fail(`${issue?.path.join(".")}: ${issue?.message}`);
  }
  const unknown = Object.keys(table).filter(key => !(key in known.shape));
  return unknown.length > 0 ? { ...result.data, warning: `${CONFIG_FILE}: unknown key ${unknown.join(", ")}` } : result.data;
};

export const intervals = (config: Config) => ({ interval: config.interval_ms, measuredInterval: config.measured_interval_ms });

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
