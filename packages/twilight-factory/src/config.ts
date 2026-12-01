import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { z } from "zod";

export const CONFIG_FILE = ".twilightfactory.toml";

const schema = (zod: typeof z) =>
  zod.strictObject({
    agents: zod
      .strictObject({
        auto: zod.boolean().default(false),
        skip_labels: zod.array(zod.string()).default(["icebox"]),
        // This box has run out of memory with too many agents at once.
        max: zod.int().positive().default(2),
      })
      .prefault({}),
    poll_ms: zod.number().int().positive().optional(),
    refresh_ms: zod.number().int().positive().optional(),
    // The review bar's maximum: unreviewed lines that fill it.
    review_chunk_size: zod.number().int().positive().default(1000),
    // A shell command run at the repo root each time tf fast-forwards main, e.g. to rebuild tf itself.
    after_pull: zod.string().optional(),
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

const configFile = async (cwd: string) => {
  const { stdout } = await promisify(execFile)("git", ["rev-parse", "--show-toplevel"], { cwd });
  return path.join(stdout.trim(), CONFIG_FILE);
};

// Parsers load lazily so the config never slows startup (#274).
export const loadConfig = async (cwd: string): Promise<Config> => {
  const text = await read(await configFile(cwd));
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

// smol-toml writes the table back without the file's comments.
export const saveAutoMode = async (cwd: string, auto: boolean): Promise<void> => {
  const file = await configFile(cwd);
  const { parse, stringify } = await import("smol-toml");
  const table = parse((await read(file)) ?? "");
  const agents = typeof table.agents === "object" && table.agents !== null && !Array.isArray(table.agents) ? table.agents : {};
  await writeFile(file, stringify({ ...table, agents: { ...agents, auto } }));
};

const MINUTE = 60 * 1000;

// The env vars let specs run in milliseconds. A broken config shows in the status; until it is fixed, tf keeps the defaults.
export const timing = async (cwd: string) => {
  const config = await loadConfig(cwd).catch(() => undefined);
  return {
    poll: Number(process.env.TF_POLL_MS) || config?.poll_ms || MINUTE,
    refresh: Number(process.env.TF_REFRESH_MS) || config?.refresh_ms || MINUTE,
  };
};
