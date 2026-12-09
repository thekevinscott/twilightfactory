import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { githubRepo } from './github-repo.js';
import type { RepoEntry } from './repo-files.js';
import { chat, chatAsk } from './review-chat.js';

const MARK = 'x-tf-review';
const FIRST_PORT = 41_000;
const PORTS = 1000;

// The port comes from the checkout, so it stays the same across restarts of its loop.
const reviewPort = (checkout: string) => FIRST_PORT + (createHash('sha256').update(checkout).digest().readUInt32BE(0) % PORTS);

// The URL names the configured host, so the page opens from another machine.
const urlHost = (host: string | undefined) => {
  if (host === undefined || host === '') {
    return 'localhost';
  }
  return host.includes(':') ? `[${host}]` : host;
};

export interface ReviewReads {
  reviews: {
    list: () => Promise<object[]>;
    image: (hash: string, name: string) => Promise<string | undefined>;
    mark: (hash: string) => Promise<{ found: boolean; url?: string }>;
    changed: (seen: number) => Promise<number>;
    diff: (hash: string) => Promise<object>;
    pullRequest: (hash: string) => Promise<object | undefined>;
  };
  files: (path: string) => Promise<object | undefined>;
}

const SITE = fileURLToPath(new URL('../review-site/', import.meta.url));

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

const typeOf = (file: string) => TYPES[path.extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream';

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

const sendFile = (res: ServerResponse, file: string) => {
  res.writeHead(200, { 'content-type': typeOf(file) });
  createReadStream(file).pipe(res);
};

const segments = (pathname: string) => pathname.split('/').filter(Boolean).map(decodeURIComponent);

// Every `/files/<path>` is the one file browser page, which reads its path from the URL.
const FILES_PAGE = /^\/files(?:\/|$)/;

const serveStatic = async (res: ServerResponse, pathname: string) => {
  let name = decodeURIComponent(pathname.slice(1));
  if (pathname === '/') {
    name = 'index.html';
  } else if (FILES_PAGE.test(pathname)) {
    name = 'files.html';
  }
  const file = path.join(SITE, name);
  const found = file.startsWith(SITE) && (await stat(file).catch(() => undefined))?.isFile();
  return found ? sendFile(res, file) : json(res, 404, {});
};

const answerReviews = async (reads: ReviewReads, req: IncomingMessage, res: ServerResponse, rest: string[]) => {
  const [hash = '', name = ''] = rest;
  if (req.method === 'POST' && name === 'reviewed') {
    const { found, url } = await reads.reviews.mark(hash);
    return json(res, found ? 200 : 404, { hash, url });
  }
  if (req.method !== 'GET') {
    return json(res, 405, {});
  }
  if (hash === '') {
    return json(res, 200, await reads.reviews.list());
  }
  if (name === 'diff') {
    return json(res, 200, await reads.reviews.diff(hash));
  }
  if (name === 'pull-request') {
    const found = await reads.reviews.pullRequest(hash);
    return found ? json(res, 200, found) : json(res, 404, {});
  }
  const image = await reads.reviews.image(hash, name);
  return image === undefined ? json(res, 404, {}) : sendFile(res, image);
};

// `/api/files/<path>` is a folder or file at main's head, drawn for the file browser (#1629).
const answerFiles = async (checkout: string, reads: ReviewReads, req: IncomingMessage, res: ServerResponse, rest: string[]) => {
  if (req.method !== 'GET') {
    return json(res, 405, {});
  }
  const entry = (await reads.files(rest.join('/'))) as RepoEntry | undefined;
  if (!entry) {
    return json(res, 404, {});
  }
  const repo = await githubRepo(checkout);
  const { renderEntry } = await import('./render-source.js');
  return json(res, 200, { repo: repo.split('/').at(-1), ...(await renderEntry(entry)) });
};

// POST `/api/chat` asks Claude Code about the open card (#1628).
const answerChat = async (checkout: string, req: IncomingMessage, res: ServerResponse) => {
  if (req.method !== 'POST') {
    return json(res, 405, {});
  }
  const ask = await chatAsk(req).catch(() => undefined);
  if (ask === undefined) {
    return json(res, 400, {});
  }
  const reply = await chat(checkout, ask).catch(() => undefined);
  return reply ? json(res, 200, reply) : json(res, 502, { error: "Claude Code didn't answer" });
};

// Pages hear of each change to the review files as a server-sent event, and reload their list (#1482). The loop
// follows the files only once a page listens, so it opens no dirsql instance before the site is read. The first
// count sends one too, for a change made before it.
const reviewEvents = (reads: ReviewReads) => {
  const pages = new Set<ServerResponse>();
  let following = false;
  const follow = (seen: number) => {
    reads.reviews.changed(seen).then(
      next => {
        for (const page of pages) {
          page.write('event: reviews\ndata: \n\n');
        }
        follow(next);
      },
      () => setTimeout(() => follow(seen), 1000),
    );
  };
  return (req: IncomingMessage, res: ServerResponse) => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    res.write(': listening\n\n');
    pages.add(res);
    req.on('close', () => pages.delete(res));
    if (!following) {
      following = true;
      follow(-1);
    }
  };
};

// `/api/reviews` lists the review files; `/api/reviews/<hash>/<image>` serves an image beside one;
// `/api/reviews/<hash>/diff` is its commit's diff (#1504);
// `/api/reviews/<hash>/pull-request` is a `target = "pr"` one's merged pull request (#1507);
// POST `/api/reviews/<hash>/reviewed` marks one reviewed through a PR of its own (#1446, #1460).
const handler = (checkout: string, reads: ReviewReads) => {
  const events = reviewEvents(reads);
  return async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader(MARK, '1');
    const { pathname } = new URL(req.url ?? '/', 'http://tf');
    const [api, route, ...rest] = segments(pathname);
    if (api !== 'api') {
      return serveStatic(res, pathname);
    }
    if (route === 'events') {
      return events(req, res);
    }
    if (route === 'reviews') {
      return answerReviews(reads, req, res, rest);
    }
    if (route === 'files') {
      return answerFiles(checkout, reads, req, res, rest);
    }
    if (route === 'chat') {
      return answerChat(checkout, req, res);
    }
    return json(res, 404, {});
  };
};

// The review site, served by tf's loop on the `[review.server]` host and port. Resolves to its URL once it listens.
export const serveReviewSite = async (checkout: string, reads: ReviewReads) => {
  // A broken config shows in tf's status; the review still opens on the defaults.
  const options = (await loadConfig(checkout).catch(() => undefined))?.review?.server ?? {};
  const host = typeof options.host === 'string' ? options.host : undefined;
  const port = typeof options.port === 'number' ? options.port : reviewPort(checkout);
  const answer = handler(checkout, reads);
  const server = createServer((req, res) => {
    answer(req, res).catch(() => {
      if (!res.headersSent) {
        json(res, 500, {});
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    // "localhost" can bind ::1 alone, while clients that resolve localhost to 127.0.0.1 get refused (#1216).
    server.listen(port, host ?? '127.0.0.1', () => resolve());
  });
  return `http://${urlHost(host)}:${port}/`;
};
