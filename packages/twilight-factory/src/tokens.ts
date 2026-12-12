import { execFile } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { inBatches } from './in-batches.js';
import { localDay } from './local-day.js';

export interface Spent {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

interface Turn extends Spent {
  agent: string;
  day: string;
}

interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

const TF_AGENT = /^(?:(?:issue|pr) #\d+|agent [\w.-]+)$/;

const descriptionOf = async (file: string) => {
  try {
    const { description } = JSON.parse(await readFile(file.replace(/\.jsonl$/, '.meta.json'), 'utf8')) as { description?: unknown };
    return typeof description === 'string' && TF_AGENT.test(description) ? description : undefined;
  } catch {
    // No meta file: not one of tf's agents.
  }
};

const turnOf = (line: string, agent: string, since: number) => {
  try {
    const { timestamp, message } = JSON.parse(line) as { timestamp?: string; message?: { id?: string; usage?: Usage } };
    const at = Date.parse(timestamp ?? '');
    const usage = message?.usage;
    if (!usage || Number.isNaN(at) || at < since) {
      return;
    }
    const turn: Turn = {
      agent,
      day: localDay(at),
      input: usage.input_tokens ?? 0,
      output: usage.output_tokens ?? 0,
      cacheRead: usage.cache_read_input_tokens ?? 0,
      cacheWrite: usage.cache_creation_input_tokens ?? 0,
    };
    return { id: message.id, turn };
  } catch {
    // A line still being written.
  }
};

const USAGE = Buffer.from('"usage"');
const NEWLINE = 0x0a;

// Claude Code writes a turn's usage on each of its content blocks, so a message id counts once. Tool results make up
// most of a transcript, so only lines holding a usage are decoded; decoding all of them took seconds a week (#3327).
const turnsIn = async (file: string, since: number) => {
  if ((await stat(file)).mtimeMs < since) {
    return [];
  }
  const agent = await descriptionOf(file);
  if (!agent) {
    return [];
  }
  const bytes = await readFile(file);
  const seen = new Set<string>();
  const turns: Turn[] = [];
  for (let at = bytes.indexOf(USAGE); at !== -1; ) {
    const start = bytes.lastIndexOf(NEWLINE, at) + 1;
    const newline = bytes.indexOf(NEWLINE, at);
    const end = newline === -1 ? bytes.length : newline;
    const found = turnOf(bytes.toString('utf8', start, end), agent, since);
    if (found && !(found.id && seen.has(found.id))) {
      seen.add(found.id ?? '');
      turns.push(found.turn);
    }
    at = newline === -1 ? -1 : bytes.indexOf(USAGE, end);
  }
  return turns;
};

// tf's agents are subagents of the Claude Code session in the main checkout, so their transcripts sit in its project
// folder, at <session>/subagents/agent-<id>.jsonl, with agent-<id>.meta.json naming the agent.
const transcriptsOf = async (cwd: string) => {
  const { stdout } = await promisify(execFile)('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, encoding: 'utf8' });
  const config = process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude');
  const project = path.join(config, 'projects', path.dirname(stdout.trim()).replace(/[^a-zA-Z0-9]/g, '-'));
  const list = (folder: string) => {
    try {
      return readdirSync(folder, { withFileTypes: true });
    } catch {
      return [];
    }
  };
  return list(project)
    .filter(session => session.isDirectory())
    .flatMap(session => {
      const folder = path.join(project, session.name, 'subagents');
      return list(folder)
        .filter(file => /^agent-.+\.jsonl$/.test(file.name))
        .map(file => path.join(folder, file.name));
    });
};

const add = <Label extends string>(totals: Map<string, Spent & Record<Label, string>>, label: Label, key: string, turn: Spent) => {
  const total = totals.get(key) ?? ({ [label]: key, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } as Spent & Record<Label, string>);
  total.input += turn.input;
  total.output += turn.output;
  total.cacheRead += turn.cacheRead;
  total.cacheWrite += turn.cacheWrite;
  totals.set(key, total);
};

const all = ({ input, output, cacheRead, cacheWrite }: Spent) => input + output + cacheRead + cacheWrite;

// The tokens tf's agents spent from `since` on, per day and per agent, read from Claude Code's transcripts (#3213).
export const tokens = async (cwd: string, since: string) => {
  const from = Date.parse(`${since}T00:00:00`);
  const days = new Map<string, Spent & { day: string }>();
  const agents = new Map<string, Spent & { agent: string }>();
  const files = await transcriptsOf(cwd);
  const turns = (await inBatches(files, file => turnsIn(file, from))).flat();
  for (const turn of turns) {
    add(days, 'day', turn.day, turn);
    add(agents, 'agent', turn.agent, turn);
  }
  return {
    days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
    agents: [...agents.values()].sort((a, b) => all(b) - all(a) || a.agent.localeCompare(b.agent)),
  };
};
