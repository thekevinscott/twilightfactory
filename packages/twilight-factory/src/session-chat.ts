import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { closeSync, fstatSync, mkdirSync, openSync, statSync, watch, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runningSubagents, subagentTurns } from './session-agents.js';
import { lastLineEnd, NEWLINE, readAt, recentTurns, type Turn, turnsIn } from './session-transcript.js';

// The review site's chat is the Claude Code session that runs tf's mod (#2172). Its transcript on disk is the chat:
// the page follows it, and a message from the page goes into the session through the mod's prompt API, never a
// second Claude. The mod holds a request open here for as long as it runs, naming its session and transcript; that
// open request is the only way in, and it ends with the mod or the loop, so a restart keeps nothing.

// Calls `write` with the transcript's latest turns, then each one added, until `stop` resolves. Not dirsql: each of its
// watches holds a libuv pool thread, which starves the loop's file reads (#1214). An inotify watch on the folder holds none.
const followTurns = (transcript: string, write: (turn: Turn) => void, stop: Promise<unknown>) => {
  const root = path.dirname(transcript);
  const name = path.basename(transcript);
  // Where the next unread line starts; unset until the first read, and again once the transcript shrinks.
  let offset: number | undefined;
  const readAdded = () => {
    const size = statSync(transcript, { throwIfNoEntry: false })?.size ?? 0;
    if (offset !== undefined && size === offset) {
      return;
    }
    const fd = openSync(transcript, 'r');
    try {
      if (offset === undefined || size < offset) {
        offset = lastLineEnd(fd, size);
        for (const turn of recentTurns(fd, offset)) {
          write(turn);
        }
      }
      const added = readAt(fd, offset, size);
      for (const turn of turnsIn(added, offset)) {
        write(turn);
      }
      offset += added.lastIndexOf(NEWLINE) + 1;
    } finally {
      closeSync(fd);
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

// How often the chat looks again at the session's subagents.
const AGENTS_MS = 1000;

// Calls `write` with the session's running subagents, then again each time the list or an agent's activity changes,
// until `stop` resolves. A poll: their folder may not exist until the first one starts.
const followAgents = (transcript: string, write: (agents: unknown) => void, stop: Promise<unknown>) => {
  let last: string | undefined;
  const look = () => {
    const agents = runningSubagents(transcript);
    const now = JSON.stringify(agents);
    if (now !== last) {
      last = now;
      write(agents);
    }
  };
  const timer = setInterval(look, AGENTS_MS);
  void stop.then(() => clearInterval(timer));
  look();
};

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

// A browser waits 3 s before it follows a dropped stream again; the loop restarts often (#2754).
export const STREAM_RETRY_MS = 250;

// GET `/chat/stream`: the active session's turns as server-sent events, `reset` first whenever the session changes.
const stream = (res: ServerResponse, active: () => Promise<string | undefined>) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  res.write(`retry: ${STREAM_RETRY_MS}\n: tf\n\n`);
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
    followAgents(transcript, agents => open(res) && res.write(`event: agents\ndata: ${JSON.stringify(agents)}\n\n`), stop);
  };
  const onChange = () => void follow();
  bridged.on('change', onChange);
  res.on('close', () => {
    bridged.off('change', onChange);
    stopFollowing();
  });
  void follow();
};

// GET `/chat/earlier?before=<byte>`: the page of the active session's turns whose lines start before `before`, the
// `at` of the oldest turn the page has. An empty page means it has reached the session's start.
const earlier = async (res: ServerResponse, url: URL, active: () => Promise<string | undefined>) => {
  const before = Number(url.searchParams.get('before'));
  const pid = await active().catch(() => undefined);
  const transcript = pid === undefined ? undefined : bridges.get(pid)?.transcript;
  if (!Number.isSafeInteger(before) || before < 0 || transcript === undefined) {
    return json(res, transcript === undefined ? 409 : 400, { turns: [] });
  }
  let fd: number;
  try {
    fd = openSync(transcript, 'r');
  } catch {
    return json(res, 200, { turns: [] });
  }
  try {
    return json(res, 200, { turns: recentTurns(fd, Math.min(before, fstatSync(fd).size)) });
  } finally {
    closeSync(fd);
  }
};

// GET `/chat/agent?id=<id>`: the latest turns of one of the active session's subagents.
const agent = async (res: ServerResponse, url: URL, active: () => Promise<string | undefined>) => {
  const pid = await active().catch(() => undefined);
  const transcript = pid === undefined ? undefined : bridges.get(pid)?.transcript;
  if (transcript === undefined) {
    return json(res, 409, { turns: [] });
  }
  return json(res, 200, { turns: subagentTurns(transcript, url.searchParams.get('id') ?? '') });
};

interface Image {
  type?: unknown;
  data?: unknown;
}

// A mod's prompt can't carry image bytes into Claude Code (#2579), so each image goes to a file the session can open,
// named by its bytes, and the message names its path.
const saveImages = (images: Image[]) => {
  const dir = path.join(tmpdir(), 'tf-chat-images');
  mkdirSync(dir, { recursive: true });
  return images.map(({ type, data }) => {
    const bytes = Buffer.from(String(data), 'base64');
    const ext = /^image\/(?<ext>[a-z0-9.+-]+)$/.exec(String(type))?.groups?.ext?.replace(/\W.*$/, '') ?? 'png';
    const file = path.join(dir, `${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.${ext}`);
    writeFileSync(file, bytes);
    return file;
  });
};

const isImage = (image: Image) => typeof image?.data === 'string' && image.data !== '' && typeof image.type === 'string' && image.type.startsWith('image/');

// POST `/chat` with `{ message, images? }`: into the active session, as if Kevin typed it there. Each image is
// `{ type, data }`, its MIME type and base64 bytes.
const send = async (req: IncomingMessage, res: ServerResponse, active: () => Promise<string | undefined>) => {
  const parsed = await readBody(req)
    .then(body => JSON.parse(body) as { message?: unknown; images?: unknown })
    .catch(() => undefined);
  const message = typeof parsed?.message === 'string' ? parsed.message.trim() : undefined;
  const images = Array.isArray(parsed?.images) ? (parsed.images as Image[]) : [];
  if (message === undefined || !images.every(isImage) || (message === '' && images.length === 0)) {
    return json(res, 400, {});
  }
  const pid = await active().catch(() => undefined);
  const to = pid === undefined ? undefined : bridges.get(pid);
  if (!to) {
    return json(res, 409, { error: 'no Claude Code session runs tf here' });
  }
  to.send([message, ...saveImages(images)].filter(Boolean).join('\n\n'));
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
  if (method === 'GET' && url.pathname === '/chat/earlier') {
    await earlier(res, url, active);
    return true;
  }
  if (method === 'GET' && url.pathname === '/chat/agent') {
    await agent(res, url, active);
    return true;
  }
  if (method === 'POST' && url.pathname === '/chat') {
    await send(req, res, active);
    return true;
  }
  return false;
};
