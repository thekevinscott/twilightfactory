import { createReadStream } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { LoopReads } from './active-session.js';
import { STREAM_RETRY_MS } from './session-chat.js';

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

const readText = (req: IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += String(chunk);
    });
    req.on('end', () => {
      try {
        const { text } = JSON.parse(body || '{}');
        resolve(typeof text === 'string' ? text.trim() : '');
      } catch {
        resolve('');
      }
    });
    req.on('error', reject);
  });

const fileIssue = async (file: NonNullable<Reviews['fileIssue']>, req: IncomingMessage, hash: string, res: ServerResponse) => {
  const text = await readText(req);
  if (!text) {
    return json(res, 400, { hash, error: 'say what should change' });
  }
  const { found, url } = await file(hash, text);
  return json(res, found ? 200 : 404, { hash, url });
};

// `/reviews/<hash>/<image>` serves an image beside a review file; `/reviews/<hash>/diff` is its commit's diff (#1504);
// `/reviews/<hash>/pull-request` is a `target = "pr"` one's merged pull request (#1507);
// POST `/reviews/<hash>/reviewed` marks one reviewed on the one marks pull request (#1446, #1460, #2592);
// POST `/reviews/<hash>/issue` with `{ text }` files an issue led by that text and quoting it, then marks it reviewed (#2591, #2609).
const answerReview = async (reviews: Reviews, req: IncomingMessage, hash: string, name: string, res: ServerResponse) => {
  const method = req.method ?? '';
  if (method === 'POST' && name === 'reviewed') {
    const { found, url } = await reviews.mark([hash]);
    return json(res, found ? 200 : 404, { hash, url });
  }
  if (method === 'POST' && name === 'issue' && reviews.fileIssue) {
    return fileIssue(reviews.fileIssue, req, hash, res);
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

// The pane's writes, each as the mod's key or button does it.
const answerWrite = async (reads: LoopReads | undefined, res: ServerResponse, url: URL, top: string | undefined, rest: string[]) => {
  const [hash = '', name = ''] = rest;
  // POST `/issues/<N>/start` is start agent on the tf pane's issue view (#2105, #2119).
  const issue = Number(hash);
  const onIssue = top === 'issues' && rest.length === 2 && Number.isInteger(issue) && issue > 0;
  if (onIssue && name === 'start' && reads?.start) {
    json(res, 200, await reads.start(issue));
    return true;
  }
  // POST `/issues/<N>/icebox` and `/issues/<N>/thaw` are the board's drags into and out of Icebox (#2879).
  if (onIssue && (name === 'icebox' || name === 'thaw') && reads?.icebox) {
    json(res, 200, await reads.icebox(issue, name === 'icebox'));
    return true;
  }
  // POST `/issues/<N>/close?pullRequests=<a>,<b>` is the pane's x (#2104).
  if (onIssue && name === 'close' && reads?.close) {
    const pullRequests = (url.searchParams.get('pullRequests') ?? '').split(',').filter(Boolean).map(Number).filter(Number.isInteger);
    json(res, 200, await reads.close(issue, pullRequests));
    return true;
  }
  // POST `/reviews/reviewed?hashes=<a>,<b>` is "Mark all on this pull request reviewed" (#2592).
  if (top === 'reviews' && rest.length === 1 && hash === 'reviewed' && reads?.reviews) {
    const hashes = (url.searchParams.get('hashes') ?? '').split(',').filter(Boolean);
    const { found, url: opened } = await reads.reviews.mark(hashes);
    json(res, found ? 200 : 404, { hashes, url: opened });
    return true;
  }
  return answerLoopWrite(reads, res, url, top, rest);
};

// The writes that act on the loop's machines rather than on one issue or review.
const answerLoopWrite = async (reads: LoopReads | undefined, res: ServerResponse, url: URL, top: string | undefined, rest: string[]) => {
  // POST `/release?sha=<sha>` is the pane's release button (#2252).
  if (top === 'release' && rest.length === 0 && reads?.release) {
    json(res, 200, await reads.release(url.searchParams.get('sha') ?? ''));
    return true;
  }
  // POST `/train/start?pulls=<a>,<b>` is the system tab's "Start a train now" (#2732), or its new-train drop (#2872).
  if (top === 'train' && rest.join('/') === 'start' && reads?.startTrain) {
    const pulls = (url.searchParams.get('pulls') ?? '').split(',').filter(Boolean).map(Number).filter(Number.isInteger);
    json(res, 200, await reads.startTrain(pulls));
    return true;
  }
  return false;
};

// Server-sent events, one per notice from now on: nothing is kept, so a page sees only what comes while it listens (#2109).
const streamNotices = (notices: NonNullable<LoopReads['notices']>, req: IncomingMessage, res: ServerResponse) => {
  const stop = notices(line => res.write(`data: ${line}\n\n`));
  req.on('close', stop);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  res.write(`retry: ${STREAM_RETRY_MS}\n\n`);
};

// The newest system view any stream built. A view can take many seconds to build, so a page that opens the system tab
// gets this one at once and the fresh one when it is built (#3225). Held in memory for the screen only.
const lastViews = new WeakMap<LoopReads, object>();

// Server-sent events, each the whole system: every machine with its state and the inputs it decided from (#2533), and
// the system tab's view beside them, so the review site has one live stream (#2701). The view is read again after each
// machine's run; runs during a read fold into one more read after it, and a failed read keeps the last view.
const streamMachines = (reads: LoopReads, req: IncomingMessage, res: ServerResponse) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  res.flushHeaders();
  let machines: object[] = [];
  let system = lastViews.get(reads);
  let sent: string | undefined;
  const send = () => {
    const body = JSON.stringify(system === undefined ? { machines } : { machines, system });
    if (body !== sent && !res.writableEnded) {
      sent = body;
      res.write(`data: ${body}\n\n`);
    }
  };
  let reading = false;
  let again = false;
  const readSystem = async () => {
    const view = reads.system;
    if (!view) {
      return;
    }
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    do {
      again = false;
      const built = await view().catch(() => undefined);
      if (built !== undefined) {
        system = built;
        lastViews.set(reads, built);
      }
      send();
    } while (again);
    reading = false;
  };
  const stops = [
    reads.machines?.(all => {
      machines = all;
      send();
    }),
    reads.systemChanges?.(() => void readSystem()),
  ];
  req.on('close', () => {
    for (const stop of stops) {
      stop?.();
    }
  });
  if (system !== undefined) {
    send();
  }
  void readSystem();
};

// The review site's routes with a path in them. False when the URL is none of them.
export const answerReviewSite = async (reads: LoopReads | undefined, req: IncomingMessage, res: ServerResponse, url: URL) => {
  const [top, ...rest] = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const method = req.method ?? '';
  const [hash = '', name = ''] = rest;
  if (top === 'notices' && rest.length === 0 && reads?.notices && method === 'GET') {
    streamNotices(reads.notices, req, res);
    return true;
  }
  if (top === 'machines' && rest.length === 0 && reads?.machines && method === 'GET') {
    streamMachines(reads, req, res);
    return true;
  }
  if (top === 'reviews' && reads?.reviews && rest.length === 2) {
    await answerReview(reads.reviews, req, hash, name, res);
    return true;
  }
  // `/files/<path>` is a folder or file at main's head, read by the files page's VS Code (#1629, #1965).
  if (top === 'files' && reads?.files && method === 'GET') {
    const entry = await reads.files(rest.join('/'));
    json(res, entry ? 200 : 404, entry ?? {});
    return true;
  }
  return method === 'POST' && answerWrite(reads, res, url, top, rest);
};
