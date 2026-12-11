import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import type { StartAgent } from './agent-host.js';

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
      extensions: [require.resolve('pi-claude-bridge/src/index.ts'), fileURLToPath(new URL('./agent-tools.js', import.meta.url))],
      ...(model ? { model } : {}),
    },
  };
  pi.events.emit('pi-subagents:runtime-agent-register:v1', request);
  if (!request.result) {
    throw new Error(`pi-subagents did not register the ${name} agent`);
  }
  if (!request.result.ok) {
    throw request.result.error;
  }
  const { registration } = request.result;
  // tf learns of completion itself; the notice would start a turn of the main agent (patches/pi-subagents).
  const off = pi.events.on('pi-subagents:completion-notify:v1', notice => {
    const quiet = notice as { agent?: string; quiet: boolean };
    if (quiet.agent === name) {
      quiet.quiet = true;
    }
  });
  // The issues view marks what tf's agents work on, so they stay out of Pi's async widget (patches/pi-subagents).
  const offWidget = pi.events.on('pi-subagents:widget-job:v1', widgetRequest => {
    const job = widgetRequest as { agents: string[]; hidden: boolean };
    if (job.agents.includes(name)) {
      job.hidden = true;
    }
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
  const off = pi.events.on('subagent:async-complete', event => {
    const { id: doneId, runId } = event as { id?: string; runId?: string };
    if ((runId ?? doneId) !== id) {
      return;
    }
    off();
    done();
  });
};

// Resolves with the run id.
const call = (pi: ExtensionAPI, name: string, params: Record<string, unknown>, onDone: () => void): Promise<string | undefined> =>
  new Promise((resolve, reject) => {
    const requestId = randomUUID();
    const off = pi.events.on(`subagents:rpc:v1:reply:${requestId}`, reply => {
      off();
      const { success, error, data } = reply as {
        success: boolean;
        error?: { message: string };
        data?: { details?: { asyncId?: string } };
      };
      const id = data?.details?.asyncId;
      if (id !== undefined && success) {
        onComplete(pi, id, onDone);
      }
      if (!success) {
        reject(new Error(`${name}: ${error?.message ?? 'spawn failed'}`));
        return;
      }
      if (id === undefined) {
        onDone();
      }
      resolve(id);
    });
    pi.events.emit('subagents:rpc:v1:request', { version: 1, requestId, method: 'spawn', params, source: { extension: 'twilightfactory' } });
  });

export const startAgent = (pi: ExtensionAPI, name: string, cwd: string, task: string, onDone: () => void = () => undefined): Promise<string | undefined> =>
  // No intercom bridge: no contact_supervisor and no instructions to ask the chat. Agents answer their own questions
  // from the code, GitHub and AGENTS.md (#512, #1207).
  call(pi, name, { agent: name, task, cwd, intercomBridge: { mode: 'off' } }, onDone);

export const piAgents =
  (pi: ExtensionAPI): StartAgent =>
  (name, cwd, task, onDone) =>
    startAgent(pi, name, cwd, task, onDone);

// Opens pi-subagents' fleet inspector on the run (patches/pi-subagents); settles when it closes.
export const openAgent = async (pi: ExtensionAPI, ctx: ExtensionContext, id: string): Promise<void> => {
  const request: { version: 1; runId: string; ctx: ExtensionContext; opened?: Promise<void> } = { version: 1, runId: id, ctx };
  pi.events.emit('pi-subagents:fleet-open:v1', request);
  if (!request.opened) {
    throw new Error('pi-subagents did not open its fleet inspector');
  }
  await request.opened;
};

// A screen the drilldown draws inside its own, `rows` high.
export interface EmbeddedAgent {
  render: (width: number) => string[];
  close: () => void;
}

interface FleetComponent {
  render: (width: number) => string[];
  dispose?: () => void;
}

// The fleet inspector lays itself out to 85% of the terminal's rows (pi-subagents' fleetLayout).
const FLEET_SHARE = 0.85;

// The fleet inspector on the run, drawn into the caller's screen instead of an overlay of its own. It gets a ctx whose
// ui.custom hands its component back here, and a terminal sized so it fills `rows`. It takes no keys; Enter opens the real one.
export const embedAgent = async (
  pi: ExtensionAPI,
  id: string,
  screen: { rows: () => number; requestRender: () => void; theme: unknown },
): Promise<EmbeddedAgent> => {
  let component: FleetComponent | undefined;
  let closed = false;
  let finish: (() => void) | undefined;
  let onBuilt: () => void = () => undefined;
  const built = new Promise<void>(resolve => {
    onBuilt = resolve;
  });
  const tui = {
    terminal: {
      get rows() {
        return Math.ceil(screen.rows() / FLEET_SHARE);
      },
    },
    requestRender: () => screen.requestRender(),
  };
  const custom = (factory: (tui: unknown, theme: unknown, keybindings: unknown, done: () => void) => FleetComponent) =>
    new Promise<void>(resolve => {
      finish = resolve;
      component = factory(tui, screen.theme, undefined, resolve);
      onBuilt();
      if (closed) {
        resolve();
      }
    });
  // openSubagentFleet uses only these two of ctx.
  const embedded = { ui: { custom, setWidget: () => undefined } } as unknown as ExtensionContext;
  await Promise.race([built, openAgent(pi, embedded, id)]);
  return {
    render: width => {
      const rows = screen.rows();
      const lines = component?.render(width).slice(0, rows) ?? [];
      return [...lines, ...Array.from({ length: rows - lines.length }, () => '')];
    },
    close: () => {
      closed = true;
      component?.dispose?.();
      finish?.();
    },
  };
};
