import { createHash } from 'node:crypto';
import { type IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createServer, type Plugin, type ProxyOptions, type ServerOptions } from 'vite';
import { loopUrl } from './active-session.js';
import { loadConfig } from './config.js';
import { githubRepo } from './github-repo.js';

const MARK = 'x-tf-review';
const FIRST_PORT = 41_000;
const PORTS = 1000;

// The port comes from the checkout, so every session of one checkout finds the server another started.
export const reviewPort = (checkout: string) => FIRST_PORT + (createHash('sha256').update(checkout).digest().readUInt32BE(0) % PORTS);

const serving = async (url: string) => {
  const answer = await fetch(url, { signal: AbortSignal.timeout(2000) }).catch(() => undefined);
  return answer?.headers.get(MARK) === '1';
};

// The URL names the configured host, so the page opens from another machine and the check below finds a server
// bound to that host alone.
const urlHost = (host: unknown) => {
  if (typeof host !== 'string' || host === '') {
    return 'localhost';
  }
  return host.includes(':') ? `[${host}]` : host;
};

const FILES_PAGE = /^\/files(?:\/|$)/;

// Every `/files/<path>` is the one file browser page, which reads its path from the URL.
const filesPage: Plugin = {
  name: 'tf-files-page',
  configureServer(server) {
    server.middlewares.use((req: IncomingMessage, _res: ServerResponse, next: () => void) => {
      if (FILES_PAGE.test(new URL(req.url ?? '/', 'http://tf').pathname)) {
        req.url = '/files.html';
      }
      next();
    });
  },
};

const NO_LOOP = JSON.stringify({ error: "tf isn't running" });

const noLoop = (res: ServerResponse) => res.writeHead(503, { 'content-type': 'application/json' }).end(NO_LOOP);

// A checkout with no GitHub repo has no loop to proxy to.
const noRepo: Plugin = {
  name: 'tf-no-repo',
  configureServer(server) {
    server.middlewares.use('/api', (_req: IncomingMessage, res: ServerResponse) => noLoop(res));
  },
};

// tf's loop answers /api on its port, with the handler its socket serves. With no loop there is nothing to read (#1474).
const toLoop = (repo: string): ProxyOptions => ({
  target: loopUrl(repo),
  rewrite: pathname => pathname.replace(/^\/api/, ''),
  configure: proxy => {
    proxy.on('error', (_error, _req, res) => {
      if (res instanceof ServerResponse && !res.headersSent) {
        noLoop(res);
      }
    });
  },
});

// Prints the review site's URL: at once when a server for this checkout already answers, else once it has
// started one, which then runs until this process ends.
export const reviewServer = async (checkout: string) => {
  // A broken config shows in tf's status; the review still opens on the defaults.
  const options: ServerOptions = (await loadConfig(checkout).catch(() => undefined))?.review?.server ?? {};
  const port = options.port ?? reviewPort(checkout);
  const url = `http://${urlHost(options.host)}:${port}/`;
  if (!(await serving(url))) {
    const repo = await githubRepo(checkout).catch(() => undefined);
    const server = await createServer({
      configFile: false,
      root: fileURLToPath(new URL('../review-site', import.meta.url)),
      logLevel: 'silent',
      clearScreen: false,
      plugins: repo === undefined ? [filesPage, noRepo] : [filesPage],
      server: {
        proxy: repo === undefined ? {} : { '/api': toLoop(repo) },
        // "localhost" can bind ::1 alone, while clients that resolve localhost to 127.0.0.1 get refused (#1216).
        host: '127.0.0.1',
        strictPort: true,
        ...options,
        port,
        headers: { ...options.headers, [MARK]: '1' },
      },
    });
    await server.listen();
  }
  process.stdout.write(`${url}\n`);
};
