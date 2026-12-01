import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { z } from "zod";

export const CONFIG_FILE = ".twilightfactory.toml";

const schema = (zod: typeof z) =>
  zod.strictObject({
    // The review bar's maximum: unreviewed lines that fill it.
    review_chunk_size: zod.number().int().positive().default(1000),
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
