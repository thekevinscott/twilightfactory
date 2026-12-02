import { randomUUID } from "node:crypto";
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
