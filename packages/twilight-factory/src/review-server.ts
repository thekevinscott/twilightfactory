import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { Agent, get, type IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, type InlineConfig, type Plugin, type ProxyOptions, type ServerOptions, type ViteDevServer } from 'vite';
import { askLoop, loopUrl } from './active-session.js';
import { watchCode } from './code-version.js';
import { loadConfig } from './config.js';
import { githubRepo } from './github-repo.js';

const MARK = 'x-tf-review';
// Below Linux's range for outgoing connections (32768 up), where a connection on a busy machine could already hold it
// (#2442), and above the loop's ports (loop-port.ts).
const FIRST_PORT = 30_000;
const PORTS = 1000;

// The port comes from the checkout, so every session of one checkout finds the server another started.
export const reviewPort = (checkout: string) => FIRST_PORT + (createHash('sha256').update(checkout).digest().readUInt32BE(0) % PORTS);

// Its own agent: fetch and http's global agent send a localhost URL through any HTTP proxy the environment names
// under NODE_USE_ENV_PROXY, which never finds the server (#2766).
const serving = (url: string) =>
  new Promise<boolean>(resolve => {
    const ask = get(url, { timeout: 2000, agent: new Agent() }, answer => {
      answer.resume();
      resolve(answer.headers[MARK] === '1');
    });
    ask.on('timeout', () => ask.destroy());
    ask.on('error', () => resolve(false));
  });

const LOSER_WAIT_MS = 15_000;

const answersSoon = async (url: string) => {
  const until = Date.now() + LOSER_WAIT_MS;
  while (Date.now() < until) {
    if (await serving(url)) {
      return true;
    }
    await new Promise(resolve => {
      setTimeout(resolve, 250);
    });
  }
  return false;
};

// The URL names the configured host, so the page opens from another machine and the check below finds a server
// bound to that host alone.
const urlHost = (host: unknown) => {
  if (typeof host !== 'string' || host === '') {
    return 'localhost';
  }
  return host.includes(':') ? `[${host}]` : host;
};

// The pane's tabs are one page, which reads its tab, and the files tab its path, from the URL (#2182).
const TAB_PAGE = /^\/(?:mod\/?|trains\/?|system\/?|files(?:\/.*)?)$/;

const filesPage: Plugin = {
  name: 'tf-files-page',
  configureServer(server) {
    server.middlewares.use((req: IncomingMessage, _res: ServerResponse, next: () => void) => {
      const { pathname } = new URL(req.url ?? '/', 'http://tf');
      if (TAB_PAGE.test(pathname)) {
        req.url = '/index.html';
      }
      next();
    });
  },
};

const NO_LOOP = JSON.stringify({ error: "tf isn't running" });

const noLoop = (res: ServerResponse) => res.writeHead(503, { 'content-type': 'application/json' }).end(NO_LOOP);

// A checkout with no GitHub repo has no loop to proxy to.
const noRepo = (repo: string | undefined): Plugin => ({
  name: 'tf-no-repo',
  configureServer(server) {
    if (repo === undefined) {
      server.middlewares.use('/api', (_req: IncomingMessage, res: ServerResponse) => noLoop(res));
    }
  },
});

// tf's loop answers /api on its port, with the handler its socket serves. With no loop there is nothing to read (#1474).
const toLoop = (repo: string): ProxyOptions => ({
  target: loopUrl(repo),
  rewrite: pathname => pathname.replace(/^\/api/, ''),
  configure: proxy => {
    proxy.on('error', (_error, _req, res) => {
      if (res instanceof ServerResponse && !res.headersSent) {
        noLoop(res);
      } else {
        res.destroy();
      }
    });
    // A loop that dies mid-answer leaves the page's open stream hanging unless it ends too, so the page can follow again (#2265).
    proxy.on('proxyRes', (proxyRes, _req, res) => {
      proxyRes.on('close', () => {
        if (!proxyRes.complete) {
          res.destroy();
        }
      });
    });
  },
});

const RETRY_MS = 1000;

// Only the loop watches the review files (#1474). Undefined when no loop answers. Over the socket, since fetch
// would send a localhost URL through any HTTP proxy the environment names.
const changed = async (repo: string, seen: number) => {
  const answer = await askLoop(repo, 'GET', `/reviews/changed?seen=${seen}`).catch(() => undefined);
  return answer?.status === 200 ? (answer.body.count as number) : undefined;
};

// Waits for the loop's first count before the server listens, so a change made once the URL prints reaches the page.
const followReviews = async (repo: string, send: () => void) => {
  const follow = (seen: number) => {
    changed(repo, seen).then(
      next => {
        if (next === undefined) {
          return setTimeout(() => follow(seen), RETRY_MS);
        }
        if (seen !== -1) {
          send();
        }
        follow(next);
      },
      () => undefined,
    );
  };
  follow((await changed(repo, -1)) ?? -1);
};

// Two sessions of one checkout can start at once, as a mod's own server and the review command (#2766). The one
// that loses the port prints the winner's URL once it answers.
// Vite takes port 0 by finding a free port, closing it and binding again, so a process in between can take it first.
const listenFree = async (server: ViteDevServer, port: number, tries = 5): Promise<unknown> =>
  server.listen().catch(error => {
    if (port !== 0 || tries <= 1 || !/already in use/.test(String(error))) {
      throw error;
    }
    return listenFree(server, port, tries - 1);
  });

const listenOrFind = async (server: ViteDevServer, port: number, url: () => string) => {
  try {
    await listenFree(server, port);
    return { port: (server.httpServer?.address() as AddressInfo | null)?.port ?? port, own: true };
  } catch (error) {
    await server.close();
    if (port === 0 || !(await answersSoon(url()))) {
      throw error;
    }
    return { port, own: false };
  }
};

const SITE = fileURLToPath(new URL('../review-site', import.meta.url));
const PUBLIC = fileURLToPath(new URL('../review-dist', import.meta.url));

// Compiles the page, every module it imports and its stylesheets (asked for as `?direct`) before the URL prints, so the
// first page load is as fast as the rest instead of waiting on the dev server to compile each file (#2884).
const warm = async (server: ViteDevServer) => {
  const styles = (await readdir(SITE)).filter(name => name.endsWith('.css')).map(name => server.warmupRequest(`/${name}?direct`));
  await Promise.all([
    readFile(path.join(SITE, 'index.html'), 'utf8').then(html => server.transformIndexHtml('/index.html', html)),
    server.warmupRequest('/@vite/client'),
    ...styles,
  ]);
  await server.waitForRequestsIdle();
};

const DIRECT = /[?&]direct$/;

// Asks for the page and every module compiled above over HTTP, as a browser would, so the server's own first answers
// aren't paid by the first load either: compiling alone left that load twice as slow as the next on CI (#2884).
const load = async (server: ViteDevServer, base: string) => {
  const ask = (url: string, accept = '*/*') =>
    fetch(new URL(url, base), { headers: { accept } })
      .then(answer => answer.arrayBuffer())
      .catch(() => undefined);
  await ask('/mod/', 'text/html');
  const urls = [...server.environments.client.moduleGraph.urlToModuleMap.keys()];
  await Promise.all(urls.map(url => (DIRECT.test(url) ? ask(url.replace(DIRECT, ''), 'text/css') : ask(url))));
  // The files tab's built VS Code too, or the first click on a fresh server pays for its first reads (#3280).
  const workbench = await readdir(path.join(PUBLIC, 'workbench')).catch(() => []);
  await Promise.all(workbench.filter(name => /\.(?:js|css)$/.test(name)).map(name => ask(`/workbench/${name}`)));
};

// Vite empties a shared library folder it finds without libraries, and swaps in its own build when done, under the pages
// of servers already reading it: their next import fails and the page never draws (#3615). So a server that finds none
// builds them in a folder of its own and moves them in only while none are there; a server that lost keeps the winner's.
const prebuild = async (config: InlineConfig, cacheDir: string) => {
  const shared = path.join(cacheDir, 'deps');
  if (existsSync(path.join(shared, '_metadata.json'))) {
    return;
  }
  const own = `${cacheDir}-${process.pid}`;
  const builder = await createServer({ ...config, cacheDir: own, server: { middlewareMode: true, ws: false, watch: null } });
  try {
    const optimizer = builder.environments.client.depsOptimizer;
    await optimizer?.init();
    await Promise.all(Object.values(optimizer?.metadata.discovered ?? {}).map(({ processing }) => processing));
  } finally {
    await builder.close();
  }
  await mkdir(cacheDir, { recursive: true });
  await rename(path.join(own, 'deps'), shared).catch(() => undefined);
  await rm(own, { recursive: true, force: true });
};

const CLOSE_MS = 2000;

// The page's scripts are served live from the checkout, but compiled with what this build defines, so a server left on
// an old build breaks pages that need a newer one (#3221). It runs again on the new build in place: the same process,
// port and output, so whoever reads its URL keeps reading.
const restartOnRebuild = (server: ViteDevServer) => {
  let restarting = false;
  watchCode(async () => {
    if (restarting || process.execve === undefined) {
      return;
    }
    restarting = true;
    await Promise.race([
      server.close(),
      new Promise(resolve => {
        setTimeout(resolve, CLOSE_MS);
      }),
    ]).catch(() => undefined);
    process.execve(process.execPath, [process.execPath, ...process.execArgv, ...process.argv.slice(1)], process.env);
  });
};

// Prints the review site's URL: at once when a server for this checkout already answers, else once it has
// started one, which then runs until this process ends.
export const reviewServer = async (checkout: string) => {
  // A broken config shows in tf's status; the review still opens on the defaults.
  const options: ServerOptions = (await loadConfig(checkout).catch(() => undefined))?.review?.server ?? {};
  let port = options.port ?? reviewPort(checkout);
  const url = () => `http://${urlHost(options.host)}:${port}/`;
  const repo = await githubRepo(checkout).catch(() => undefined);
  // Port 0 takes whatever port the system has free, so there is no earlier server of this checkout to find (#2342).
  if (port === 0 || !(await serving(url()))) {
    const cacheDir = path.join(SITE, '..', 'node_modules', '.vite', `review-${(process.env.NODE_ENV || 'development').replace(/\W/g, '_')}`);
    const config: InlineConfig = {
      configFile: false,
      root: SITE,
      // The files tab's VS Code, built ahead, so the dev server doesn't bundle it on the first click (#2215).
      publicDir: PUBLIC,
      tsconfig: 'tsconfig.json',
      // One folder of prebuilt libraries per NODE_ENV, the one build setting that differs between servers: a server
      // under another NODE_ENV deleted the shared folder under running pages (#3454). Servers that agree share a warm
      // one, so a new server's first page doesn't wait on a fresh build.
      cacheDir,
      logLevel: 'silent',
      clearScreen: false,
      // The page fades a closed row for as long as the mod does, which the same settings shorten in specs (#3051).
      define: {
        __TF_FADE__: JSON.stringify({ hold: process.env.TF_FADE_HOLD_MS, duration: process.env.TF_FADE_MS }),
      },
      // One plugin list for every checkout: Vite keys its shared cache of prebuilt libraries on the plugins' names, and a
      // server whose key differs deletes that cache under the pages of servers already running (#3278).
      plugins: [filesPage, noRepo(repo)],
      // A cold cache found by discovery held the page's first load about 600ms after the URL printed; the page's
      // libraries named up front are built before it prints. A new library the page imports goes in this list.
      optimizeDeps: { noDiscovery: true, include: ['idiomorph', 'marked', 'mermaid', 'chart.js/auto'] },
      server: {
        proxy: repo === undefined ? {} : { '/api': toLoop(repo) },
        // "localhost" can bind ::1 alone, while clients that resolve localhost to 127.0.0.1 get refused (#1216).
        host: '127.0.0.1',
        strictPort: true,
        ...options,
        port,
        headers: { ...options.headers, [MARK]: '1' },
      },
    };
    await prebuild(config, cacheDir).catch(() => undefined);
    const server = await createServer(config);
    if (repo !== undefined) {
      await followReviews(repo, () => server.ws.send({ type: 'custom', event: 'tf:reviews' }));
    }
    let own: boolean;
    ({ port, own } = await listenOrFind(server, port, url));
    if (own) {
      // A page that fails to compile shows its error in the browser, so the URL still prints.
      await warm(server).catch(() => undefined);
      await load(server, server.resolvedUrls?.local[0] ?? server.resolvedUrls?.network[0] ?? url());
      restartOnRebuild(server);
    }
  }
  process.stdout.write(`${url()}\n`);
};
