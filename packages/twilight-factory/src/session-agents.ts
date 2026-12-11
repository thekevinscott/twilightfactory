import { closeSync, fstatSync, openSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { NEWLINE, readAt, recentTurns } from './session-transcript.js';

// The review chat's list of the session's subagents, as Claude Code's terminal shows them (#2641). Claude Code keeps
// each one's transcript at <session>/subagents/agent-<id>.jsonl beside the session's own, and agent-<id>.meta.json
// naming it; the meta file gains `finished` once the agent is done.
export interface Subagent {
  id: string;
  name: string;
  activity: string;
}

// An agent whose process died never gets `finished`; one silent this long is taken for gone.
const SILENT_MS = 30 * 60 * 1000;
const CHUNK = 64 * 1024;
// How far back to look for the agent's latest step; a line longer than this, such as a huge Write, is skipped.
const SCAN = 4 * 1024 * 1024;
const ACTIVITY_CHARS = 120;
const ID = /^[\w-]+$/;

const folderOf = (transcript: string) => path.join(transcript.replace(/\.jsonl$/, ''), 'subagents');

interface Block {
  type?: unknown;
  text?: unknown;
  name?: unknown;
  input?: Record<string, unknown>;
}

const firstLine = (text: string) => {
  const line = text.trim().split('\n')[0] ?? '';
  return line.length > ACTIVITY_CHARS ? `${line.slice(0, ACTIVITY_CHARS - 1)}…` : line;
};

// What one step of the agent says it is doing: a tool call as Claude Code labels it, else its text.
const stepOf = (blocks: Block[]) => {
  const tool = blocks.findLast(block => block?.type === 'tool_use' && typeof block.name === 'string');
  if (tool) {
    const input = tool.input ?? {};
    const about = ['description', 'command', 'file_path', 'pattern', 'prompt', 'url'].map(key => input[key]).find(value => typeof value === 'string');
    return firstLine(typeof about === 'string' ? `${tool.name}(${about})` : String(tool.name));
  }
  const text = blocks.findLast(block => block?.type === 'text' && typeof block.text === 'string');
  return text ? firstLine(String(text.text)) : undefined;
};

// The step an assistant line of the transcript shows, if it is one.
const stepIn = (line: string) => {
  if (!line.includes('"type":"assistant"')) {
    return;
  }
  try {
    const { type, message } = JSON.parse(line) as { type?: unknown; message?: { content?: unknown } };
    const content = message?.content;
    return type === 'assistant' && Array.isArray(content) ? stepOf(content as Block[]) : undefined;
  } catch {
    // A line still being written.
  }
};

// The whole lines of the file's last SCAN bytes, newest first.
const linesBack = function* linesBack(fd: number) {
  const { size } = fstatSync(fd);
  let carry = Buffer.alloc(0);
  for (let to = size; to > 0 && size - to < SCAN; ) {
    const from = Math.max(0, to - CHUNK);
    const bytes = Buffer.concat([readAt(fd, from, to), carry]);
    const cut = from === 0 ? 0 : bytes.indexOf(NEWLINE) + 1;
    yield* bytes.subarray(cut).toString('utf8').split('\n').reverse();
    carry = bytes.subarray(0, cut);
    to = from;
  }
};

const activityOf = (file: string) => {
  let fd: number;
  try {
    fd = openSync(file, 'r');
  } catch {
    return '';
  }
  try {
    for (const line of linesBack(fd)) {
      const step = stepIn(line);
      if (step) {
        return step;
      }
    }
    return '';
  } finally {
    closeSync(fd);
  }
};

// The session's subagents still at work, by name.
export const runningSubagents = (transcript: string, now = Date.now()): Subagent[] => {
  const folder = folderOf(transcript);
  let files: string[];
  try {
    files = readdirSync(folder);
  } catch {
    return [];
  }
  return files
    .flatMap(file => {
      const id = /^agent-(?<id>.+)\.meta\.json$/.exec(file)?.groups?.id;
      if (id === undefined) {
        return [];
      }
      const lines = path.join(folder, `agent-${id}.jsonl`);
      try {
        const meta = JSON.parse(readFileSync(path.join(folder, file), 'utf8')) as { description?: unknown; finished?: unknown };
        const written = statSync(lines, { throwIfNoEntry: false })?.mtimeMs;
        if (meta.finished === true || written === undefined || now - written > SILENT_MS) {
          return [];
        }
        return [{ id, name: typeof meta.description === 'string' ? meta.description : id, activity: activityOf(lines) }];
      } catch {
        return [];
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name));
};

// The latest turns of one subagent's own transcript; none for an id that isn't one.
export const subagentTurns = (transcript: string, id: string) => {
  if (!ID.test(id)) {
    return [];
  }
  let fd: number;
  try {
    fd = openSync(path.join(folderOf(transcript), `agent-${id}.jsonl`), 'r');
  } catch {
    return [];
  }
  try {
    return recentTurns(fd, fstatSync(fd).size, true);
  } finally {
    closeSync(fd);
  }
};
