import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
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
    // Take the repo's webhooks through `gh webhook forward` and poll only every poll_ms, to catch what they miss (#744).
    webhooks: zod.boolean().optional(),
    // The review bar's maximum: unreviewed lines that fill it.
    review_chunk_size: zod.number().int().positive().default(1000),
    // A shell command run at the repo root each time tf fast-forwards main, e.g. to rebuild tf itself.
    after_pull: zod.string().optional(),
    // How long tf waits after a passing run on main before testing again, and how often it forces a measured run.
    interval_ms: zod.number().optional(),
    measured_interval_ms: zod.number().optional(),
    // Auto mode (#306): tf starts an agent on each open issue by itself, at most max_running at a time.
    agents: zod
      .object({
        auto: zod.boolean().default(false),
        skip_labels: zod.array(zod.string()).default(["icebox"]),
        max_running: zod.number().int().positive().default(3),
      })
      .prefault({}),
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
  const agents = table.agents as Record<string, unknown> | undefined;
  const unknown = [
    ...Object.keys(table).filter(key => !(key in known.shape)),
    ...Object.keys(agents ?? {}).filter(key => !(key in known.shape.agents.unwrap().shape)).map(key => `agents.${key}`),
  ];
  return unknown.length > 0 ? { ...result.data, warning: `${CONFIG_FILE}: unknown key ${unknown.join(", ")}` } : result.data;
};

const AUTO_LINE = /^auto\s*=.*$/mu;
const AGENTS_TABLE = /^\[agents\][^\n]*\n?/mu;

const appendTable = (text: string, line: string) => {
  if (text === "") { return `[agents]\n${line}\n`; }
  return `${text}${text.endsWith("\n") ? "" : "\n"}\n[agents]\n${line}\n`;
};

// Sets auto in the [agents] table, or adds the line or the table, and leaves every other line as it was.
export const withAuto = (text: string, on: boolean) => {
  const line = `auto = ${on}`;
  const table = AGENTS_TABLE.exec(text);
  if (table === null) { return appendTable(text, line); }
  const head = `${text.slice(0, table.index)}${table[0]}${table[0].endsWith("\n") ? "" : "\n"}`;
  const rest = text.slice(table.index + table[0].length);
  const end = rest.search(/^\[/mu);
  const body = end === -1 ? rest : rest.slice(0, end);
  const tail = end === -1 ? "" : rest.slice(end);
  const settled = AUTO_LINE.test(body) ? body.replace(AUTO_LINE, line) : `${line}\n${body}`;
  return `${head}${settled}${tail}`;
};

// Rewrites only the one line, so the file's comments and other keys stay as they were.
export const setAutoAgents = async (cwd: string, on: boolean) => {
  const { stdout } = await promisify(execFile)("git", ["rev-parse", "--show-toplevel"], { cwd });
  const file = path.join(stdout.trim(), CONFIG_FILE);
  await writeFile(file, withAuto((await read(file)) ?? "", on));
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
    webhooks: process.env.TF_WEBHOOKS === undefined ? (config?.webhooks ?? false) : process.env.TF_WEBHOOKS === "1",
  };
};
