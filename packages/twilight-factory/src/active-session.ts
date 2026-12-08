import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type RequestListener, request, type Server } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { githubRepo } from './github-repo.js';
import { answerWarnings, type Warning } from './main-label.js';

// One Claude Code session per repository writes: the oldest whose tf-session unit runs. tf's loop answers
// for it over HTTP on a Unix socket, and derives it from systemd on every call, so a restart changes nothing.

// Calls the mod makes before it changes anything.
const WRITES = new Set(['agent', 'release', 'dispatch', 'review', 'close', 'claim']);

const unitName = (repo: string) => repo.replaceAll(/[^A-Za-z0-9]+/g, '-');

export const socketPath = (repo: string) => path.join(process.env.XDG_RUNTIME_DIR || tmpdir(), 'twilightfactory', `${unitName(repo)}.sock`);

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

// What the loop reads with its own client, so `tf state` and `tf status` cost no reads of their own (#1158).
export interface LoopReads {
  state: () => Promise<object>;
  status: () => Promise<string[]>;
  issue?: (number: number) => Promise<object>;
  // The loop's first read. The socket listens before it ends, so state and issue wait for it (#1667).
  ready?: Promise<unknown>;
  prompt?: (kind: 'issue' | 'pr', number: number) => Promise<object>;
  // The rest read the checkout's one dirsql instance, which is the loop's (#1474).
  agentPrompt?: (name: string) => Promise<object>;
  settings?: { list: () => Promise<object>; set: (key: string, value: unknown) => Promise<object> };
  // `tf test`: runs the specs `args` name on GitHub Actions at `sha` and answers once the run ends (#1650).
  test?: (sha: string, args: string[]) => Promise<object>;
  agents?: () => Promise<object[]>;
  reviews?: {
    list: () => Promise<object[]>;
    image: (hash: string, name: string) => Promise<string | undefined>;
    mark: (hash: string) => Promise<{ found: boolean; url?: string }>;
    // Answers once the review files change past `seen`, so the review site pushes them to its page (#1482).
    changed: (seen: number) => Promise<number>;
    // The flagged commit's diff, read from git (#1504).
    diff: (hash: string) => Promise<object>;
    // A `target = "pr"` review's merged pull request, read from GitHub only when its card shows (#1507).
    pullRequest?: (hash: string) => Promise<object | undefined>;
  };
  // A folder or file at main's head, for the review site's file browser (#1629).
  files?: (path: string) => Promise<object | undefined>;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

// A build reads GitHub, whose queue can hold it past the mod's wait (#1231, #1352). A read starts the next build and
// answers with it if it is quick, else with the last one built; only the first read waits for one. Answering the last
// one at once showed a closed issue open until the pane's next read (#1573).
const QUICK_MS = 500;
// A build that never finishes would be joined by every read forever (#1237). Past this it is dropped and reported.
const BUILD_MS = 30_000;

class DeadlinePassed extends Error {}

const latest = (build: () => Promise<object>, buildMs: number) => {
  let last: { builtAt: string; warnings?: object[] } | undefined;
  let missed: DeadlinePassed | undefined;
  let building: Promise<object> | undefined;
  const deadline = () =>
    sleep(buildMs, undefined, { ref: false }).then(() => {
      throw new DeadlinePassed(`the state build passed its ${buildMs}ms deadline`);
    });
  const rebuild = () => {
    // builtAt lets the pane tell an earlier snapshot from a fresh one (#1238).
    building ??= Promise.race([build(), deadline()])
      .then(
        value => {
          last = { ...value, builtAt: new Date().toISOString() };
          missed = undefined;
          return last;
        },
        (error: unknown) => {
          if (error instanceof DeadlinePassed) {
            missed = error;
          }
          throw error;
        },
      )
      .finally(() => {
        building = undefined;
      });
    return building;
  };
  const late: Warning = { kind: 'deadline', text: 'GitHub is slow: the last read passed its deadline' };
  return () => {
    const shown = last;
    // A dropped build is reported once, on the read after it, which starts no build; the next read builds afresh (#1352).
    if (shown && missed) {
      missed = undefined;
      return Promise.resolve({ ...shown, warnings: [late, ...(shown.warnings ?? [])] });
    }
    const fresh = rebuild();
    if (!shown) {
      return fresh;
    }
    const quick = fresh.catch(() => undefined);
    return Promise.race([quick, sleep(QUICK_MS, undefined, { ref: false })]).then(built => built ?? shown);
  };
};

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

// How often the loop checks its socket file is still its own (#1635).
const OWN_SOCKET_MS = 5000;

const inode = (file: string) => statSync(file, { throwIfNoEntry: false })?.ino;

// Listens on the socket, taking it over from a loop that died. A file that replaced it while no loop answers there
// is taken back, so a stray `tf run` that unlinked it and exited leaves this loop reachable (#1635).
const listenOwn = (file: string, handler: RequestListener) => {
  let server: Server | undefined;
  let own: number | undefined;
  const bind = () => {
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
      if (!(await answers(file))) {
        bind();
      }
    } finally {
      checking = false;
    }
  };
  mkdirSync(path.dirname(file), { recursive: true });
  bind();
  const timer = setInterval(() => void check(), OWN_SOCKET_MS).unref();
  return {
    close: () => {
      clearInterval(timer);
      server?.close();
    },
  };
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
  const reviews = reads?.reviews;
  if (reviews) {
    readsAt.set('/reviews', async () => ({ reviews: await reviews.list() }));
    readsAt.set('/reviews/image', async url => ({ path: (await reviews.image(param(url, 'hash'), param(url, 'name'))) ?? null }));
    postsAt.set('/reviews/reviewed', url => reviews.mark(param(url, 'hash')));
    readsAt.set('/reviews/diff', url => reviews.diff(param(url, 'hash')));
    readsAt.set('/reviews/changed', async url => ({ count: await reviews.changed(Number(url.searchParams.get('seen') ?? -1)) }));
    const { pullRequest } = reviews;
    if (pullRequest) {
      readsAt.set('/reviews/pull-request', async url => ({ pullRequest: (await pullRequest(param(url, 'hash'))) ?? null }));
    }
  }
  const files = reads?.files;
  if (files) {
    readsAt.set('/files', async url => ({ entry: (await files(param(url, 'path'))) ?? null }));
  }
  const handler: RequestListener = async (req, res) => {
    const reply = (status: number, body: object) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const url = new URL(req.url ?? '/', 'http://tf');
    // A failed read answers 500.
    const read = (from: () => Promise<object>) =>
      from().then(
        body => reply(200, body),
        (error: unknown) => reply(500, { error: message(error) }),
      );
    const answer = { GET: readsAt, POST: postsAt }[req.method ?? '']?.get(url.pathname);
    if (answer) {
      return read(() => answer(url));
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
  return listenOwn(file, handler);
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
  pathname: '/state' | '/status' | '/settings' | '/agents' | `/state?${string}` | `/issue?${string}` | `/prompt?${string}` | `/settings?${string}`,
  method: 'GET' | 'POST' = 'GET',
) => {
  const answer = await askLoop(await githubRepo(cwd), method, pathname).catch(() => undefined);
  if (!answer) {
    throw new Error(NO_LOOP);
  }
  if (answer.status !== 200) {
    throw new Error(NO_READ);
  }
  return answer.body;
};
