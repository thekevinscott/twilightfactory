import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const require = createRequire(import.meta.url);

export const registerAgent = (
  pi: ExtensionAPI,
  name: string,
  { description, systemPrompt, model }: { description: string; systemPrompt: string; model?: string },
): { dispose: () => void } => {
  const request: {
    version: 1;
    name: string;
    definition: { description: string; systemPrompt: string; extensions: string[]; model?: string };
    result?: { ok: true; registration: { dispose: () => void } } | { ok: false; error: Error };
  } = {
    version: 1,
    name,
    definition: {
      description,
      systemPrompt,
      // Background children load only these extensions; the parent's claude-bridge model resolves through it.
      extensions: [require.resolve("pi-claude-bridge/src/index.ts"), fileURLToPath(new URL("./agent-tools.js", import.meta.url))],
      ...(model ? { model } : {}),
    },
  };
  pi.events.emit("pi-subagents:runtime-agent-register:v1", request);
  if (!request.result) { throw new Error(`pi-subagents did not register the ${name} agent`); }
  if (!request.result.ok) { throw request.result.error; }
  const { registration } = request.result;
  // tf learns of completion itself; the notice would start a turn of the main agent (patches/pi-subagents).
  const off = pi.events.on("pi-subagents:completion-notify:v1", (notice) => {
    const quiet = notice as { agent?: string; quiet: boolean };
    if (quiet.agent === name) { quiet.quiet = true; }
  });
  // The issues view marks what tf's agents work on, so they stay out of Pi's async widget (patches/pi-subagents).
  const offWidget = pi.events.on("pi-subagents:widget-job:v1", (widgetRequest) => {
    const job = widgetRequest as { agents: string[]; hidden: boolean };
    if (job.agents.includes(name)) { job.hidden = true; }
  });
  return {
    dispose: () => {
      off();
      offWidget();
      registration.dispose();
    },
  };
};

// pi-subagents starts runners detached, in their own process group, so they outlive tf unless tf stops them.
const runners = new Map<string, number>();

const stopGroup = (pid: number) => {
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    // Already gone.
  }
};

// A killed tf can't stop its runners, and pi-subagents stops only runs of the current session, so tf records each
// runner on disk and the next tf stops what is left before it starts that agent again in the same repo.
// Under tmp, so the records go with a reboot, as the runners do.
// The owner is the tf that started the runner; while it runs, the runner is its own, not left behind.
interface RunnerRecord { agent: string; cwd: string; pid: number; started?: string; owner?: number; ownerStarted?: string }

const recordsDir = () => path.join(tmpdir(), `twilightfactory-runners-${process.getuid?.() ?? "user"}`);
const recordPath = (id: string) => path.join(recordsDir(), `${encodeURIComponent(id)}.json`);

// The kernel's start time tells a recorded runner from a later process that reused its pid.
const startTime = (pid: number): string | undefined => {
  try {
    return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]?.split(" ")[19];
  } catch {
    return undefined;
  }
};

// A killed tf that its parent has not reaped yet is a zombie, and as gone as one that was.
const running = (pid: number, started: string) => {
  try {
    const [state, ...rest] = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]?.split(" ") ?? [];
    return state !== "Z" && rest[18] === started;
  } catch {
    return false;
  }
};

const forget = (id: string) => rmSync(recordPath(id), { force: true });

const record = (id: string, runner: RunnerRecord) => {
  mkdirSync(recordsDir(), { recursive: true });
  writeFileSync(recordPath(id), JSON.stringify(runner));
};

const stopLeftBehind = (agent: string) => {
  let files: string[];
  try {
    files = readdirSync(recordsDir());
  } catch {
    return;
  }
  for (const file of files) {
    const id = decodeURIComponent(file.replace(/\.json$/, ""));
    if (runners.has(id)) { continue; }
    let runner: RunnerRecord;
    try {
      runner = JSON.parse(readFileSync(path.join(recordsDir(), file), "utf8"));
    } catch {
      continue;
    }
    if (runner.agent !== agent || runner.cwd !== process.cwd()) { continue; }
    if (runner.owner !== undefined && runner.ownerStarted !== undefined && running(runner.owner, runner.ownerStarted)) { continue; }
    if (runner.started === undefined || startTime(runner.pid) === runner.started) { stopGroup(runner.pid); }
    forget(id);
  }
};

const stopRunners = () => {
  for (const [id, pid] of runners) {
    stopGroup(pid);
    forget(id);
  }
  runners.clear();
};

// Pi has no SIGINT handler. This one runs first and steps aside, so signal-exit (loaded by Pi) still sees itself
// as the last listener and re-raises; with no other listener, re-raise here.
const onSigint = () => {
  process.off("SIGINT", onSigint);
  stopRunners();
  if (process.listenerCount("SIGINT") === 0) { process.kill(process.pid, "SIGINT"); }
};

let hooked = false;
const stopRunnersOnExit = () => {
  if (hooked) { return; }
  hooked = true;
  // Pi turns quit, SIGTERM and SIGHUP into process.exit.
  process.on("exit", stopRunners);
  process.prependListener("SIGINT", onSigint);
};

const onComplete = (pi: ExtensionAPI, id: string, done: () => void) => {
  const off = pi.events.on("subagent:async-complete", (event) => {
    const { id: doneId, runId } = event as { id?: string; runId?: string };
    if ((runId ?? doneId) !== id) { return; }
    off();
    done();
  });
};

// Forget a finished runner, so its pid is not signalled after the system reuses it.
const track = (pi: ExtensionAPI, id: string, pid: number, agent: string) => {
  runners.set(id, pid);
  record(id, { agent, cwd: process.cwd(), pid, started: startTime(pid), owner: process.pid, ownerStarted: startTime(process.pid) });
  onComplete(pi, id, () => {
    runners.delete(id);
    forget(id);
  });
};

// Resolves with the run id, which `resumeAgent` takes.
const call = (
  pi: ExtensionAPI,
  name: string,
  method: "spawn" | "resume",
  params: Record<string, string>,
  onDone: () => void,
): Promise<string | undefined> =>
  new Promise((resolve, reject) => {
    stopRunnersOnExit();
    if (method === "spawn") { stopLeftBehind(name); }
    const requestId = randomUUID();
    const pids = new Map<string, number>();
    const started = (id: string, pid: number | undefined, success: boolean) => {
      if (pid !== undefined) { track(pi, id, pid, name); }
      if (success) { onComplete(pi, id, onDone); }
    };
    const offStarted = pi.events.on("subagent:async-started", (event) => {
      const { id, pid } = event as { id: string; pid: number };
      pids.set(id, pid);
    });
    const off = pi.events.on(`subagents:rpc:v1:reply:${requestId}`, (reply) => {
      off();
      offStarted();
      const { success, error, data } = reply as {
        success: boolean;
        error?: { message: string };
        data?: { details?: { asyncId?: string } };
      };
      const id = data?.details?.asyncId;
      if (id !== undefined) { started(id, pids.get(id), success); }
      if (!success) {
        reject(new Error(`${name}: ${error?.message ?? "spawn failed"}`));
        return;
      }
      if (id === undefined) { onDone(); }
      resolve(id);
    });
    pi.events.emit("subagents:rpc:v1:request", { version: 1, requestId, method, params, source: { extension: "twilightfactory" } });
  });

export const startAgent = (
  pi: ExtensionAPI,
  name: string,
  cwd: string,
  task: string,
  onDone: () => void = () => undefined,
): Promise<string | undefined> => call(pi, name, "spawn", { agent: name, task, cwd }, onDone);

// pi-subagents revives the run from its stored session file, so the agent keeps its context.
export const resumeAgent = (
  pi: ExtensionAPI,
  name: string,
  id: string,
  message: string,
  onDone: () => void = () => undefined,
): Promise<string | undefined> => call(pi, name, "resume", { id, message }, onDone);

// Opens pi-subagents' fleet inspector on the run (patches/pi-subagents); settles when it closes.
export const openAgent = async (pi: ExtensionAPI, ctx: ExtensionContext, id: string): Promise<void> => {
  const request: { version: 1; runId: string; ctx: ExtensionContext; opened?: Promise<void> } = { version: 1, runId: id, ctx };
  pi.events.emit("pi-subagents:fleet-open:v1", request);
  if (!request.opened) { throw new Error("pi-subagents did not open its fleet inspector"); }
  await request.opened;
};
