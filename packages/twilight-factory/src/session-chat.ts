import { EventEmitter } from 'node:events';
import { closeSync, mkdirSync, openSync, readSync, statSync, watch } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';

// The review site's chat is the Claude Code session that runs tf's mod (#2172). Its transcript on disk is the chat:
// the page follows it, and a message from the page goes into the session through the mod's prompt API, never a
// second Claude. The mod holds a request open here for as long as it runs, naming its session and transcript; that
// open request is the only way in, and it ends with the mod or the loop, so a restart keeps nothing.

export interface Turn {
  // The line of the transcript it came from, so the page orders turns and drops one it already has.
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

export const turnOf = (line: string, at: number): Turn[] => {
  if (!(line.includes('"type":"user"') || line.includes('"type":"assistant"'))) {
    return [];
  }
  let entry: Entry;
  try {
    entry = JSON.parse(line) as Entry;
  } catch {
    return [];
  }
  if (entry.isMeta || entry.isSidechain || entry.isCompactSummary) {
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

// Calls `write` with each turn of the transcript, then each one added, until `stop` resolves. Not dirsql: each of its
// watches holds a libuv pool thread, which starves the loop's file reads (#1214). An inotify watch on the folder holds none.
const followTurns = (transcript: string, write: (turn: Turn) => void, stop: Promise<unknown>) => {
  const root = path.dirname(transcript);
  const name = path.basename(transcript);
  let offset = 0;
  let line = 0;
  const readAdded = () => {
    const size = statSync(transcript, { throwIfNoEntry: false })?.size ?? 0;
    if (size < offset) {
      offset = 0;
      line = 0;
    }
    if (size === offset) {
      return;
    }
    const added = Buffer.alloc(size - offset);
    const fd = openSync(transcript, 'r');
    try {
      readSync(fd, added, 0, added.length, offset);
    } finally {
      closeSync(fd);
    }
    // A line still being written waits for its newline.
    const whole = added.lastIndexOf(0x0a) + 1;
    offset += whole;
    const lines = added.subarray(0, whole).toString('utf8').split('\n').slice(0, -1);
    for (const text of lines) {
      for (const turn of turnOf(text, line)) {
        write(turn);
      }
      line += 1;
    }
  };
  mkdirSync(root, { recursive: true });
  const watcher = watch(root, (_event, file) => {
    if (file === name) {
      try {
        readAdded();
      } catch {
        // Gone between the event and the read; its next write reads it.
      }
    }
  });
  void stop.then(() => watcher.close());
  try {
    readAdded();
  } catch {
    // Not written yet: Claude Code makes it with the session's first turn.
  }
};

interface Bridge {
  transcript: string;
  send: (text: string) => void;
}

// Each running mod's open request, by its Claude Code process.
const bridges = new Map<string, Bridge>();
const bridged = new EventEmitter().setMaxListeners(0);

const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += String(chunk);
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });

const open = (res: ServerResponse) => !(res.destroyed || res.writableEnded);

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

// GET `/chat/session?session=<pid>&transcript=<path>`: a mod's request, answered with one line per message to submit.
const bridge = (res: ServerResponse, url: URL) => {
  const session = url.searchParams.get('session') ?? '';
  const transcript = url.searchParams.get('transcript') ?? '';
  if (session === '' || !path.isAbsolute(transcript)) {
    return json(res, 400, {});
  }
  res.writeHead(200, { 'content-type': 'application/x-ndjson' });
  res.write('\n');
  const own: Bridge = { transcript, send: text => open(res) && res.write(`${JSON.stringify({ text })}\n`) };
  bridges.set(session, own);
  bridged.emit('change');
  res.on('close', () => {
    if (bridges.get(session) === own) {
      bridges.delete(session);
      bridged.emit('change');
    }
  });
};

// GET `/chat/stream`: the active session's turns as server-sent events, `reset` first whenever the session changes.
const stream = (res: ServerResponse, active: () => Promise<string | undefined>) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  res.write(': tf\n\n');
  let following: string | undefined;
  let stopFollowing: () => void = () => undefined;
  const follow = async () => {
    const pid = await active().catch(() => undefined);
    const transcript = pid === undefined ? undefined : bridges.get(pid)?.transcript;
    if (transcript === following || !open(res)) {
      return;
    }
    stopFollowing();
    following = transcript;
    res.write('event: reset\ndata: {}\n\n');
    if (transcript === undefined) {
      return;
    }
    const stop = new Promise<void>(resolve => {
      stopFollowing = resolve;
    });
    followTurns(transcript, turn => open(res) && res.write(`event: turn\ndata: ${JSON.stringify(turn)}\n\n`), stop);
  };
  const onChange = () => void follow();
  bridged.on('change', onChange);
  res.on('close', () => {
    bridged.off('change', onChange);
    stopFollowing();
  });
  void follow();
};

// POST `/chat` with `{ message }`: into the active session, as if Kevin typed it there.
const send = async (req: IncomingMessage, res: ServerResponse, active: () => Promise<string | undefined>) => {
  const parsed = await readBody(req)
    .then(body => JSON.parse(body) as { message?: unknown })
    .catch(() => undefined);
  if (typeof parsed?.message !== 'string' || parsed.message.trim() === '') {
    return json(res, 400, {});
  }
  const pid = await active().catch(() => undefined);
  const to = pid === undefined ? undefined : bridges.get(pid);
  if (!to) {
    return json(res, 409, { error: 'no Claude Code session runs tf here' });
  }
  to.send(parsed.message);
  return json(res, 200, { sent: true });
};

// The chat's routes. False when the URL is none of them.
export const answerSessionChat = async (req: IncomingMessage, res: ServerResponse, url: URL, active: () => Promise<string | undefined>) => {
  const method = req.method ?? '';
  if (method === 'GET' && url.pathname === '/chat/session') {
    bridge(res, url);
    return true;
  }
  if (method === 'GET' && url.pathname === '/chat/stream') {
    stream(res, active);
    return true;
  }
  if (method === 'POST' && url.pathname === '/chat') {
    await send(req, res, active);
    return true;
  }
  return false;
};
