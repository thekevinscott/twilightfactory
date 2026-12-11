import { execFile } from 'node:child_process';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, statSync, watch } from 'node:fs';
import { createServer, type IncomingMessage, type RequestListener, request, type Server } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { paneRead } from './pane-read.js';
import { githubRepo } from './github-repo.js';
import { answerWarnings } from './main-label.js';
import { Missing } from './missing.js';
import { BUILD_MS, latest } from './latest-build.js';
import { LOOP_HOST, listenPort, portFor } from './loop-port.js';
import { answerReviewSite } from './review-api.js';
import { answerSessionChat } from './session-chat.js';
import type { LoopReads } from './loop-reads.js';
import { reviewSecret } from './token.js';

// One Claude Code session per repository writes: the oldest whose tf-session unit runs. tf's loop answers
// for it over HTTP on a Unix socket, and derives it from systemd on every call, so a restart changes nothing.
// The loop serves the same handler on a localhost port too, which the review site's Vite server proxies to (#1959).

// Calls the mod makes before it changes anything.
const WRITES = new Set(['agent', 'release', 'dispatch', 'review', 'close', 'claim']);

const unitName = (repo: string) => repo.replaceAll(/[^A-Za-z0-9]+/g, '-');

export const socketPath = (repo: string) => path.join(process.env.XDG_RUNTIME_DIR || tmpdir(), 'twilightfactory', `${unitName(repo)}.sock`);

export const loopUrl = (repo: string) => `http://${LOOP_HOST}:${portFor(socketPath(repo))}/`;

// Field 22 of /proc/<pid>/stat. Split after the command name, which may hold spaces, the list starts at field 3.
const startTime = (pid: string) => {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return Number(stat.slice(stat.lastIndexOf(') ') + 2).split(' ')[19]);
  } catch {
    return Number.NaN;
  }
};

export const activeSession = async (repo: string): Promise<string | undefined> => {
  const prefix = `tf-session-${unitName(repo)}-`;
  const { stdout } = await promisify(execFile)('systemctl', ['--user', 'list-units', '--plain', '--no-legend', '--state=active', `${prefix}*.service`]);
  const sessions = stdout
    .split('\n')
    .map(line => line.trim().split(' ')[0] ?? '')
    .filter(unit => unit.startsWith(prefix) && unit.endsWith('.service'))
    .map(unit => unit.slice(prefix.length, -'.service'.length))
    .flatMap(pid => {
      const started = startTime(pid);
      return Number.isNaN(started) ? [] : [{ pid, started }];
    });
  return sessions.sort((a, b) => a.started - b.started)[0]?.pid;
};

export type { LoopReads } from './loop-reads.js';

// The review site's key to the loop's writes, from a secret tf keeps beside its token file. Not from the token: a loop
// restarted on another token would turn away every page already open (#2578). Only its user can read the secret (#2148),
// so the review server derives it too and never waits on a loop for it (#3147).
export const reviewKey = async (repo: string) =>
  createHmac('sha256', await reviewSecret())
    .update(`tf review site ${repo}`)
    .digest('hex');

const cookies = (header: string | undefined) => (header ?? '').split(';').map(pair => pair.slice(pair.indexOf('=') + 1).trim());

const sameKey = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// A write on the port needs the key in a cookie, and a page on another origin may not send it.
const mayWrite = async (repo: string, req: IncomingMessage) => {
  const { origin } = req.headers;
  if (origin && URL.parse(origin)?.host !== req.headers.host) {
    return false;
  }
  const key = await reviewKey(repo).catch(() => undefined);
  return key !== undefined && cookies(req.headers.cookie).some(value => sameKey(value, key));
};

// The review view's link wraps in its column, so a click on it opens the plain address with no key (#2736).
const NO_KEY = "press copy link in tf's review view in Claude Code, then open the link it copies";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

// The snapshot with the warnings only its answer knows ahead of the ones it was built with.
const withAnswerWarnings = async (repo: string, answer: () => Promise<object>, asking: string | undefined) => {
  const [body, active] = await Promise.all([
    answer() as Promise<{ builtAt?: string; warnings?: object[] }>,
    asking ? activeSession(repo).catch(() => undefined) : undefined,
  ]);
  return { ...body, warnings: [...answerWarnings({ asking, active, builtAt: body.builtAt, now: Date.now() }), ...(body.warnings ?? [])] };
};

const PROBE_MS = 2000;

// True when something accepts a connection on the socket: a loop that runs.
const answers = (file: string) =>
  new Promise<boolean>(resolve => {
    const socket = connect(file);
    const done = (up: boolean) => {
      socket.destroy();
      resolve(up);
    };
    socket.setTimeout(PROBE_MS, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });

export const loopAnswers = (repo: string) => answers(socketPath(repo));

// How often the loop checks its socket file is still its own (#1635), and retries its port.
const OWN_SOCKET_MS = 5000;

const inode = (file: string) => statSync(file, { throwIfNoEntry: false })?.ino;

// Listens on the socket, taking it over from a loop that died. A file that replaced it while no loop answers there
// is taken back, so a stray `tf run` that unlinked it and exited leaves this loop reachable (#1635). One whose loop
// answers has taken over: `lost` runs, so this loop hands that loop its port too, and `regained` once it takes it back (#2415).
const listenOwn = (file: string, handler: RequestListener, { lost, regained }: { lost?: () => void; regained?: () => void }) => {
  let server: Server | undefined;
  let own: number | undefined;
  const bind = () => {
    own = undefined;
    server?.close();
    rmSync(file, { force: true });
    const next = createServer(handler);
    server = next;
    next.listen(file, () => {
      own = inode(file);
    });
  };
  let checking = false;
  const check = async () => {
    if (checking || own === undefined || inode(file) === own) {
      return;
    }
    checking = true;
    try {
      if (await answers(file)) {
        lost?.();
      } else {
        bind();
        regained?.();
      }
    } finally {
      checking = false;
    }
  };
  mkdirSync(path.dirname(file), { recursive: true });
  bind();
  const timer = setInterval(() => void check(), OWN_SOCKET_MS).unref();
  // A harness's takeover is a rename in the folder, so the watch sees it at once; the timer covers a missed one.
  // A removed socket is left to the timer.
  const watcher =
    lost === undefined
      ? undefined
      : watch(path.dirname(file), () => {
          if (inode(file) !== undefined) {
            void check();
          }
        });
  watcher?.on('error', () => watcher.close());
  watcher?.unref();
  return {
    close: () => {
      clearInterval(timer);
      watcher?.close();
      server?.close();
    },
  };
};

// The socket, and the port. Only a test harness sets TF_LOOP_PORT, to start a loop in a folder of its own that serves
// the port its readers expect. Its loops share that port and hand it over with the socket; a real loop holds its own
// port alone (#2415).
const listenBoth = (file: string, onSocket: RequestListener, onPort: RequestListener) => {
  const harness = Number(process.env.TF_LOOP_PORT) || undefined;
  const portNumber = harness ?? portFor(file);
  let port: { close: () => void } | undefined;
  const closePort = () => {
    port?.close();
    port = undefined;
  };
  const openPort = () => {
    closePort();
    port = listenPort(portNumber, onPort, OWN_SOCKET_MS, harness !== undefined);
  };
  const socket = listenOwn(file, onSocket, harness === undefined ? {} : { lost: closePort, regained: openPort });
  openPort();
  return {
    close: () => {
      socket.close();
      closePort();
    },
  };
};

// The review site's status menu starts only a plain run: measured runs stay off it (#957, #2109).
const addDispatch = (postsAt: Map<string, (url: URL) => Promise<object>>, dispatch: LoopReads['dispatch']) => {
  if (dispatch) {
    postsAt.set('/dispatch', url => (url.searchParams.get('kind') === 'plain' ? dispatch('plain') : Promise.reject(new Error('only a plain run starts here'))));
  }
};

// The review site's system tab (#1926) and analytics tab (#2866).
const addTabs = (readsAt: Map<string, (url: URL) => Promise<object>>, reads?: LoopReads) => {
  for (const [at, read] of [
    ['/system', reads?.system],
    ['/analytics', reads?.analytics],
  ] as const) {
    if (read) {
      readsAt.set(at, read);
    }
  }
};

// The review site's state diagram reads one issue's machine (#2535).
const addMachine = (readsAt: Map<string, (url: URL) => Promise<object>>, machine: LoopReads['machine']) => {
  if (machine) {
    readsAt.set('/machine', url => machine(url.searchParams));
  }
};

// `tf issue list` waits for the loop's first read, as `tf issue` does (#1667).
const addIssues = (readsAt: Map<string, (url: URL) => Promise<object>>, reads?: LoopReads) => {
  const issues = reads?.issues;
  if (issues) {
    readsAt.set('/issues', async url => {
      await reads.ready?.catch(() => undefined);
      const which = url.searchParams.get('state');
      return issues({ state: which === 'closed' || which === 'all' ? which : 'open', search: url.searchParams.get('search') ?? undefined });
    });
  }
};

export const serveActiveSession = (repo: string, reads?: LoopReads, { buildMs = BUILD_MS } = {}) => {
  const file = socketPath(repo);
  const afterReady =
    <Args extends unknown[]>(from: (...args: Args) => Promise<object>) =>
    async (...args: Args) => {
      await reads?.ready?.catch(() => undefined);
      return from(...args);
    };
  const state = reads && latest(afterReady(reads.state), buildMs);
  const lines = reads && latest(async () => ({ lines: await reads.status() }), buildMs);
  const readsAt = new Map<string, (url: URL) => Promise<object>>(
    state && lines
      ? [
          ['/state', url => withAnswerWarnings(repo, state, url.searchParams.get('session') ?? undefined)],
          ['/status', lines],
        ]
      : [],
  );
  const asked = reads?.issue && afterReady(reads.issue);
  if (asked) {
    readsAt.set('/issue', url => asked(Number(url.searchParams.get('number'))));
  }
  addMachine(readsAt, reads?.machine);
  addIssues(readsAt, reads);
  const failing = reads?.failing;
  if (failing) {
    readsAt.set('/failing', async url => ({ failing: await failing(url.searchParams.get('since') ?? '') }));
  }
  const param = (url: URL, name: string) => url.searchParams.get(name) ?? '';
  const prompt = reads?.prompt;
  const agentPrompt = reads?.agentPrompt;
  if (prompt || agentPrompt) {
    readsAt.set('/prompt', url => {
      const kind = param(url, 'kind');
      if (kind === 'agent' && agentPrompt) {
        return agentPrompt(param(url, 'name'));
      }
      if (kind === 'agent' || !prompt) {
        return Promise.reject(new Error(`this loop serves no ${kind} prompts`));
      }
      return prompt(kind === 'pr' ? 'pr' : 'issue', Number(param(url, 'number')));
    });
  }
  const postsAt = new Map<string, (url: URL) => Promise<object>>();
  const settings = reads?.settings;
  if (settings) {
    readsAt.set('/settings', settings.list);
    postsAt.set('/settings', url => settings.set(param(url, 'key'), JSON.parse(param(url, 'value'))));
  }
  const remoteTest = reads?.test;
  if (remoteTest) {
    postsAt.set('/test', url => remoteTest(param(url, 'sha'), JSON.parse(param(url, 'args') || '[]')));
  }
  const agents = reads?.agents;
  if (agents) {
    readsAt.set('/agents', async () => ({ agents: await agents() }));
  }
  const runAgent = reads?.runAgent;
  if (runAgent) {
    postsAt.set('/agents/run', url => runAgent(param(url, 'name')));
  }
  addDispatch(postsAt, reads?.dispatch);
  const reviews = reads?.reviews;
  if (reviews) {
    readsAt.set('/reviews', reviews.list);
    readsAt.set('/reviews/changed', async url => ({ count: await reviews.changed(Number(url.searchParams.get('seen') ?? -1)) }));
  }
  addTabs(readsAt, reads);
  const answerState = readsAt.get('/state');
  if (answerState) {
    readsAt.set('/pane', paneRead(answerState, settings?.list, agents, reads?.live));
  }
  const handler: RequestListener = async (req, res) => {
    const reply = (status: number, body: object) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const url = new URL(req.url ?? '/', 'http://tf');
    // A failed read answers 500, and one whose target doesn't exist 404.
    const read = (from: () => Promise<object>) =>
      from().then(
        body => reply(200, body),
        (error: unknown) => reply(error instanceof Missing ? 404 : 500, { error: message(error) }),
      );
    const answer = { GET: readsAt, POST: postsAt }[req.method ?? '']?.get(url.pathname);
    if (answer) {
      return read(() => answer(url));
    }
    const answered = await answerReviewSite(reads, req, res, url)
      .then(review => review || answerSessionChat(req, res, url, () => activeSession(repo)))
      .catch((error: unknown) => {
        reply(500, { error: message(error) });
        return true;
      });
    if (answered) {
      return;
    }
    const active = (await activeSession(repo).catch(() => undefined)) ?? null;
    if (req.method === 'GET' && url.pathname === '/active') {
      return reply(200, { session: active });
    }
    const action = /^\/write\/(?<action>[a-z-]+)$/.exec(url.pathname)?.groups?.action;
    if (req.method !== 'POST' || !action || !WRITES.has(action)) {
      return reply(404, { error: `no such call: ${req.method} ${url.pathname}` });
    }
    return url.searchParams.get('session') === active ? reply(200, { honored: true }) : reply(403, { readOnly: true, session: active });
  };
  // Only the socket gives the key, and the port takes a write only with it (#2148).
  const gated =
    (fromSocket: boolean): RequestListener =>
    async (req, res) => {
      const { pathname } = new URL(req.url ?? '/', 'http://tf');
      const reply = (status: number, body: object) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (fromSocket && req.method === 'GET' && pathname === '/key') {
        return reviewKey(repo).then(
          key => reply(200, { key }),
          (error: unknown) => reply(500, { error: message(error) }),
        );
      }
      if (!fromSocket && req.method !== 'GET' && !(await mayWrite(repo, req))) {
        return reply(403, { error: NO_KEY });
      }
      return handler(req, res);
    };
  return listenBoth(file, gated(true), gated(false));
};

export const askLoop = (repo: string, method: 'GET' | 'POST', pathname: string) =>
  new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    const req = request({ socketPath: socketPath(repo), method, path: pathname }, res => {
      let data = '';
      res.on('data', (chunk: Buffer) => {
        data += chunk.toString();
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(data) }));
    });
    req.on('error', reject);
    req.end();
  });

const NO_LOOP = "tf's loop did not answer: start it with `tf run`";
// The loop answers at once from its last read; with none yet it answers once its first read ends or passes its
// deadline (BUILD_MS). So a loop that is up is waited for, never timed out: a busy one is slow, not missing (#1462).
const NO_READ = "tf's loop could not read GitHub";

// The loop's answer to a read. It throws when no loop runs, or when the loop's read failed with nothing to answer with.
export const fromLoop = async (
  cwd: string,
  pathname:
    | `/${'state' | 'status' | 'settings' | 'pane'}`
    | `/agents${string}`
    | `/${'state' | 'pane' | 'issue' | 'issues' | 'prompt' | 'settings' | 'failing'}?${string}`,
  method: 'GET' | 'POST' = 'GET',
) => {
  const answer = await askLoop(await githubRepo(cwd), method, pathname).catch(() => undefined);
  if (!answer) {
    throw new Error(NO_LOOP);
  }
  if (answer.status === 404 && typeof answer.body.error === 'string') {
    throw new Missing(answer.body.error);
  }
  if (answer.status !== 200) {
    throw new Error(NO_READ);
  }
  return answer.body;
};
