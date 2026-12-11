import { readSync } from 'node:fs';

// Reads a Claude Code session's transcript as the review chat's turns: its latest ones read back from the end, the
// page before a given byte on scroll-up, and lines added after (#2214, #2220).

export interface Turn {
  // Where its line starts in the transcript, in bytes, so the page orders turns and drops one it already has.
  at: number;
  role: 'user' | 'assistant';
  text: string;
}

interface Entry {
  type?: unknown;
  isMeta?: unknown;
  isSidechain?: unknown;
  isCompactSummary?: unknown;
  origin?: { kind?: unknown };
  message?: { content?: unknown };
}

interface Block {
  type?: unknown;
  text?: unknown;
}

// A person's prompt, typed or sent by a plugin as theirs; not a tool result, a notice or a command's output.
const PEOPLE = new Set(['human', 'plugin']);

const texts = (content: unknown) => {
  if (typeof content === 'string') {
    return [content];
  }
  if (!Array.isArray(content) || content.some((block: Block) => block?.type === 'tool_result')) {
    return [];
  }
  return content.flatMap((block: Block) => (block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []));
};

// `sidechain` reads a subagent's own transcript, every line of which is marked as one (#2641).
export const turnOf = (line: string, at: number, sidechain = false): Turn[] => {
  if (!(line.includes('"type":"user"') || line.includes('"type":"assistant"'))) {
    return [];
  }
  let entry: Entry;
  try {
    entry = JSON.parse(line) as Entry;
  } catch {
    return [];
  }
  if (entry.isMeta || (entry.isSidechain && !sidechain) || entry.isCompactSummary) {
    return [];
  }
  const text = texts(entry.message?.content).join('\n\n').trim();
  if (text === '') {
    return [];
  }
  if (entry.type === 'assistant') {
    return [{ at, role: 'assistant', text }];
  }
  const kind = entry.origin?.kind;
  const person = kind === undefined || (typeof kind === 'string' && PEOPLE.has(kind));
  return entry.type === 'user' && person && !text.startsWith('<') ? [{ at, role: 'user', text }] : [];
};

// How many turns the page gets on open, and in each page it asks for on scrolling up. A real session's transcript runs
// to tens of megabytes (#2214), so the page gets its latest turns, read back from the end, follows new lines from there,
// and reads further back a page at a time (#2220).
const RECENT = 100;
const CHUNK = 1024 * 1024;
export const NEWLINE = 0x0a;

export const readAt = (fd: number, start: number, end: number) => {
  const bytes = Buffer.alloc(end - start);
  readSync(fd, bytes, 0, bytes.length, start);
  return bytes;
};

// Where the last whole line before `size` ends; a line still being written waits for its newline.
export const lastLineEnd = (fd: number, size: number) => {
  for (let end = size; end > 0; end -= CHUNK) {
    const start = Math.max(0, end - CHUNK);
    const at = readAt(fd, start, end).lastIndexOf(NEWLINE);
    if (at !== -1) {
      return start + at + 1;
    }
  }
  return 0;
};

// The turns of whole lines in `bytes`, which starts at `offset` in the transcript.
export const turnsIn = (bytes: Buffer, offset: number, sidechain = false) => {
  const turns: Turn[] = [];
  let start = 0;
  for (let end = bytes.indexOf(NEWLINE); end !== -1; end = bytes.indexOf(NEWLINE, start)) {
    turns.push(...turnOf(bytes.subarray(start, end).toString('utf8'), offset + start, sidechain));
    start = end + 1;
  }
  return turns;
};

// The last RECENT turns of the lines before `end`, oldest first, read back a chunk at a time.
export const recentTurns = (fd: number, end: number, sidechain = false) => {
  const found: Turn[][] = [];
  let count = 0;
  // The start of a line whose head lies in an earlier chunk.
  let carry = Buffer.alloc(0);
  for (let to = end; to > 0 && count < RECENT; ) {
    const from = Math.max(0, to - CHUNK);
    const bytes = Buffer.concat([readAt(fd, from, to), carry]);
    const cut = from === 0 ? 0 : bytes.indexOf(NEWLINE) + 1;
    if (from > 0 && cut === 0) {
      carry = bytes;
    } else {
      const turns = turnsIn(bytes.subarray(cut), from + cut, sidechain);
      found.unshift(turns);
      count += turns.length;
      carry = bytes.subarray(0, cut);
    }
    to = from;
  }
  return found.flat().slice(-RECENT);
};
