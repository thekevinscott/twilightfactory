import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import type { TerminalFactory } from 'curtaincall/vitest';
import { vi } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));
const github = fileURLToPath(new URL('../../fixtures/tf-mod/worker-guard', import.meta.url));

// Every refusal of the mod's worker guard starts with this.
export const REFUSED = 'tf-worker:';

// The prompt typed into the main session. A subagent's requests never carry it.
export const MAIN = 'start the agent';

// One model reply each. Every request takes the next step and the last repeats, so a chain of foreground agents
// gets them in order: each agent waits on the one it started.
export type Step = { agent: string; prompt: string; type?: string } | { bash: string } | { text: string };

const event = (name: string, data: object) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

const reply = (block: object, delta: object, stop: string) =>
  [
    event('message_start', {
      type: 'message_start',
      message: {
        id: 'msg_fake',
        type: 'message',
        role: 'assistant',
        model: 'claude-fake',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    }),
    event('content_block_start', { type: 'content_block_start', index: 0, content_block: block }),
    event('content_block_delta', { type: 'content_block_delta', index: 0, delta }),
    event('content_block_stop', { type: 'content_block_stop', index: 0 }),
    event('message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } }),
    event('message_stop', { type: 'message_stop' }),
  ].join('');

const toolUse = (id: string, name: string, input: object) =>
  reply({ type: 'tool_use', id, name, input: {} }, { type: 'input_json_delta', partial_json: JSON.stringify(input) }, 'tool_use');

const toolId = (step: number) => `toolu_step${step}`;

const render = (step: Step, n: number) => {
  if ('agent' in step) {
    return toolUse(toolId(n), 'Agent', { description: step.agent, prompt: step.prompt, subagent_type: step.type ?? 'general-purpose' });
  }
  if ('bash' in step) {
    return toolUse(toolId(n), 'Bash', { command: step.bash, description: 'Run a command' });
  }
  return reply({ type: 'text', text: '' }, { type: 'text_delta', text: step.text }, 'end_turn');
};

// The GitHub fixture with the steps as the fake model's replies.
const fakeModel = (steps: Step[]) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-worker-guard-'));
  cpSync(github, dir, { recursive: true });
  const messages = path.join(dir, 'anthropic.test/v1');
  mkdirSync(messages, { recursive: true });
  for (const [i, step] of steps.entries()) {
    writeFileSync(path.join(messages, `messages@${i + 1}.json`), render(step, i + 1));
    writeFileSync(path.join(messages, `messages@${i + 1}.headers.json`), JSON.stringify({ 'content-type': 'text/event-stream' }));
  }
  return dir;
};

interface Content {
  type?: string;
  tool_use_id?: string;
  content?: string | { text?: string }[];
}

const blocks = (body: string): Content[] => {
  try {
    const { messages = [] } = JSON.parse(body) as { messages?: { content?: string | Content[] }[] };
    return messages.flatMap(({ content }) => (Array.isArray(content) ? content : []));
  } catch {
    return [];
  }
};

const textOf = ({ content }: Content) => (typeof content === 'string' ? content : (content ?? []).map(part => part.text ?? '').join('\n'));

// Every tool result Claude Code sent back, by tool_use id, with the body of the request that carried it first.
const toolResults = (log: string) => {
  const found = new Map<string, { text: string; body: string }>();
  const bodies = requestLog(log)
    .filter(({ url }) => url.includes('/v1/messages'))
    .map(({ body }) => body);
  for (const body of bodies) {
    const results = blocks(body).filter(block => block.type === 'tool_result' && block.tool_use_id && !found.has(block.tool_use_id));
    for (const block of results) {
      found.set(block.tool_use_id ?? '', { text: textOf(block), body });
    }
  }
  return found;
};

export interface Outcome {
  command: string;
  // What Claude Code sent back for the command: its output, or the refusal.
  text: string;
  // The whole request that carried it, so a spec can tell which agent ran it by its prompt.
  body: string;
}

// tf's mod in Claude Code against a fake model that plays `steps`. By default Bash and Agent are allowed by settings, so only
// the mod's guard can refuse a command. Resolves with each Bash step's outcome, in order, once all have come back.
export const guardSession = async (
  terminal: TerminalFactory,
  steps: Step[],
  cwd = gitRepo(),
  permissions: object = { defaultMode: 'default', allow: ['Agent', 'Bash'] },
): Promise<Outcome[]> => {
  const { log } = await proxyRequests();
  mkdirSync(path.join(cwd, '.claude'), { recursive: true });
  writeFileSync(path.join(cwd, '.claude/settings.json'), JSON.stringify({ permissions }));
  // Claude Code starts agents in the background by default, so the main session would take the next step in parallel.
  const env = {
    ...proxyEnv(fakeModel(steps), log),
    GH_TOKEN: 'gho_mod',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
  };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.submit(MAIN);
  const bash = steps.flatMap((step, i) => ('bash' in step ? [{ command: step.bash, id: toolId(i + 1) }] : []));
  await vi.waitFor(
    () => {
      const missing = bash.filter(({ id }) => !toolResults(log).has(id));
      if (missing.length > 0) {
        throw new Error(`no result yet for ${missing.map(({ command }) => JSON.stringify(command)).join(', ')}`);
      }
    },
    { timeout: 120_000, interval: 500 },
  );
  const results = toolResults(log);
  return bash.map(({ command, id }) => {
    const { text = '', body = '' } = results.get(id) ?? {};
    return { command, text, body };
  });
};

// What became of a command: refused with `reason`, refused for some other reason, or run.
export const verdict = ({ text }: Outcome, reason: string | RegExp) => {
  if (typeof reason === 'string' ? text.includes(reason) : reason.test(text)) {
    return 'refused';
  }
  return text.includes(REFUSED) ? `refused otherwise: ${text}` : 'ran';
};

// The commands that ran in another agent than the one started with `prompt`. Its requests never carry `parent`, the prompt
// of the agent or session that started it.
export const ranElsewhere = (outcomes: Outcome[], prompt: string, parent: string) =>
  outcomes.filter(({ body }) => !body.includes(prompt) || body.includes(parent)).map(({ command }) => command);
