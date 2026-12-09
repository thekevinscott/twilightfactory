import { createReadStream } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { LoopReads } from './active-session.js';
import { chatAsk } from './review-chat.js';

const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

type Reviews = NonNullable<LoopReads['reviews']>;

// `/reviews/<hash>/<image>` serves an image beside a review file; `/reviews/<hash>/diff` is its commit's diff (#1504);
// `/reviews/<hash>/pull-request` is a `target = "pr"` one's merged pull request (#1507);
// POST `/reviews/<hash>/reviewed` marks one reviewed through a PR of its own (#1446, #1460).
const answerReview = async (reviews: Reviews, method: string, hash: string, name: string, res: ServerResponse) => {
  if (method === 'POST' && name === 'reviewed') {
    const { found, url } = await reviews.mark(hash);
    return json(res, found ? 200 : 404, { hash, url });
  }
  if (method !== 'GET') {
    return json(res, 405, {});
  }
  if (name === 'diff') {
    return json(res, 200, await reviews.diff(hash));
  }
  if (name === 'pull-request') {
    const found = await reviews.pullRequest?.(hash);
    return found ? json(res, 200, found) : json(res, 404, {});
  }
  const image = await reviews.image(hash, name);
  if (image === undefined) {
    return json(res, 404, {});
  }
  res.writeHead(200, { 'content-type': IMAGE_TYPES[path.extname(name).slice(1).toLowerCase()] ?? 'application/octet-stream' });
  createReadStream(image).pipe(res);
};

const answerChat = async (chat: NonNullable<LoopReads['chat']>, req: IncomingMessage, res: ServerResponse) => {
  const ask = await chatAsk(req).catch(() => undefined);
  if (ask === undefined) {
    return json(res, 400, {});
  }
  const reply = await chat(ask).catch(() => undefined);
  return reply ? json(res, 200, reply) : json(res, 502, { error: "Claude Code didn't answer" });
};

// The review site's routes with a path in them. False when the URL is none of them.
export const answerReviewSite = async (reads: LoopReads | undefined, req: IncomingMessage, res: ServerResponse, url: URL) => {
  const [top, ...rest] = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const method = req.method ?? '';
  const [hash = '', name = ''] = rest;
  if (top === 'reviews' && reads?.reviews && rest.length === 2) {
    await answerReview(reads.reviews, method, hash, name, res);
    return true;
  }
  // `/files/<path>` is a folder or file at main's head, read by the files page's VS Code (#1629, #1965).
  if (top === 'files' && reads?.files && method === 'GET') {
    const entry = await reads.files(rest.join('/'));
    json(res, entry ? 200 : 404, entry ?? {});
    return true;
  }
  // POST `/issues/<N>/start` is start agent on the tf pane's issue view (#2105, #2119).
  const issue = Number(hash);
  if (top === 'issues' && rest.length === 2 && name === 'start' && Number.isInteger(issue) && issue > 0 && reads?.start && method === 'POST') {
    json(res, 200, await reads.start(issue));
    return true;
  }
  // POST `/issues/<N>/close?pullRequests=<a>,<b>` is the pane's x (#2104).
  if (top === 'issues' && rest.length === 2 && name === 'close' && Number.isInteger(issue) && issue > 0 && reads?.close && method === 'POST') {
    const pullRequests = (url.searchParams.get('pullRequests') ?? '').split(',').filter(Boolean).map(Number).filter(Number.isInteger);
    json(res, 200, await reads.close(issue, pullRequests));
    return true;
  }
  // POST `/chat` asks Claude Code about the open card (#1628).
  if (top === 'chat' && rest.length === 0 && reads?.chat && method === 'POST') {
    await answerChat(reads.chat, req, res);
    return true;
  }
  return false;
};
