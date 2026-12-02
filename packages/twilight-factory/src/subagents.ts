import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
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

// The kernel's start time tells a process from a later one that reused its pid.
const startTime = (pid: number | string): string | undefined => {
  try {
    return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]?.split(" ")[19];
  } catch {
    return undefined;
  }
};

// pi-subagents starts runners detached, in their own session, so they outlive tf unless tf stops them.
// Every process tf starts inherits these, so /proc tells which tf a runner belongs to without a record.
const OWNER = "TWILIGHTFACTORY_OWNER";
const ROOT = "TWILIGHTFACTORY_ROOT";
const self = `${process.pid}:${startTime(process.pid)}`;
process.env[OWNER] = self;
process.env[ROOT] = process.cwd();

// A killed tf that its parent has not reaped yet is a zombie, and as gone as one that was.
const running = (owner: string) => {
  const [pid, started] = owner.split(":");
  try {
    const [state, ...rest] = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]?.split(" ") ?? [];
    return state !== "Z" && rest[18] === started;
  } catch {
    return false;
  }
};

const variable = (environ: string[], name: string) => environ.find(entry => entry.startsWith(`${name}=`))?.slice(name.length + 1);

// A runner leads its own session; children it starts without detaching stay in its process group.
const leadsSession = (pid: string) => readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]?.split(" ")[3] === pid;

interface Runner { pid: number; owner: string; root?: string }

const runners = (): Runner[] => {
  const found: Runner[] = [];
  const pids = readdirSync("/proc").filter(name => /^\d+$/.test(name) && Number(name) !== process.pid);
  for (const pid of pids) {
    try {
      if (!leadsSession(pid)) { continue; }
      const environ = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
      const owner = variable(environ, OWNER);
      if (owner) { found.push({ pid: Number(pid), owner, root: variable(environ, ROOT) }); }
    } catch {
      // Gone, or not this user's.
    }
  }
  return found;
};

const stopGroup = (pid: number) => {
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    // Already gone.
  }
};

// A killed tf can't stop its runners, so the next tf in the same repo stops what is left before it starts an agent.
const stopLeftBehind = () => {
  for (const runner of runners()) {
    if (runner.owner !== self && runner.root === process.cwd() && !running(runner.owner)) { stopGroup(runner.pid); }
  }
};

const stopRunners = () => {
  for (const runner of runners()) {
    if (runner.owner === self) { stopGroup(runner.pid); }
  }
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

// Resolves with the run id.
const call = (
  pi: ExtensionAPI,
  name: string,
  method: "spawn" | "resume" | "steer",
  params: Record<string, string>,
  onDone: () => void,
): Promise<string | undefined> =>
  new Promise((resolve, reject) => {
    stopRunnersOnExit();
    stopLeftBehind();
    const requestId = randomUUID();
    const off = pi.events.on(`subagents:rpc:v1:reply:${requestId}`, (reply) => {
      off();
      const { success, error, data } = reply as {
        success: boolean;
        error?: { message: string };
        data?: { details?: { asyncId?: string } };
      };
      const id = data?.details?.asyncId;
      if (id !== undefined && success) { onComplete(pi, id, onDone); }
      if (!success) {
        const failed = `${method} failed`;
        reject(new Error(`${name}: ${error?.message ?? failed}`));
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

// Revives a stopped run in its own session with one more user message; resolves with the new run's id.
export const resumeAgent = (
  pi: ExtensionAPI,
  name: string,
  runId: string,
  message: string,
  onDone: () => void = () => undefined,
): Promise<string | undefined> => call(pi, name, "resume", { runId, message }, onDone);

// Hands a running agent one more message, after its current turn.
export const steerAgent = (pi: ExtensionAPI, name: string, runId: string, message: string): Promise<string | undefined> =>
  call(pi, name, "steer", { runId, message, mode: "follow_up" }, () => undefined);

// Opens pi-subagents' fleet inspector on the run (patches/pi-subagents); settles when it closes.
export const openAgent = async (pi: ExtensionAPI, ctx: ExtensionContext, id: string): Promise<void> => {
  const request: { version: 1; runId: string; ctx: ExtensionContext; opened?: Promise<void> } = { version: 1, runId: id, ctx };
  pi.events.emit("pi-subagents:fleet-open:v1", request);
  if (!request.opened) { throw new Error("pi-subagents did not open its fleet inspector"); }
  await request.opened;
};
