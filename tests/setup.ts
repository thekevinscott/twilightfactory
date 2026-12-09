import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal, Terminal } from 'curtaincall';
import type { TerminalFactory } from 'curtaincall/vitest';
import { launch, type Mode, type Proxy as TestProxy, startProxy } from 'test-proxy';
import { afterAll, afterEach, expect, onTestFinished } from 'vitest';
import { portFor } from '../packages/twilight-factory/src/loop-port.ts';
import { label } from '../packages/twilight-factory/src/status-row.ts';
import { offPath } from './request-paths.ts';

interface StartOptions {
  fixture: string;
  log?: string;
  env?: Record<string, string>;
  cols?: number;
  rows?: number;
  cwd?: string;
}

// curtaincall ends a terminal with SIGHUP, on which Pi runs its graceful shutdown: 100-300ms a test (#274).
// No spec checks that shutdown, so the test's terminals die at once.
const gracefulKill = Terminal.prototype.kill;
Terminal.prototype.kill = function kill(this: Terminal) {
  if (this.isAlive) {
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall keeps the pty private.
    (this as unknown as { _child: { kill: (signal: string) => void } })._child.kill('SIGKILL');
  }
  return gracefulKill.call(this);
};

// curtaincall drops the emulator's replies to queries, so Pi waits out its 100ms device-attributes timeout
// on every start (#274). xterm answers as a real terminal would; send that to the program.
interface Wired {
  _screen: { onData: (listener: (data: string) => void) => void };
  _child: { write: (data: string) => void };
}
const startQuiet = Terminal.prototype.start;
Terminal.prototype.start = function start(this: Terminal) {
  startQuiet.call(this);
  const wired = this as unknown as Wired;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall keeps the emulator and pty private.
  wired._screen.onData(data => wired._child.write(data));
};

const cli = ['node', fileURLToPath(new URL('../packages/twilight-factory/dist/cli.js', import.meta.url))];

// The proxy makes a CA key on start, about 160ms a file, so only files that use it start it (#274).
// A file counts when it, or a file it imports by relative path, names a helper below.
const usesProxy = (file: string, depth = 1): boolean => {
  const source = readFileSync(file, 'utf8');
  if (/\b(?:startTf|proxyEnv|proxySession|requestLog|proxyRequests|startLoop|loopLog)\b/.test(source)) {
    return true;
  }
  if (depth === 0) {
    return false;
  }
  const imports = [...source.matchAll(/from '(?<spec>\.{1,2}\/[^']+)'/g)].map(match =>
    path.resolve(path.dirname(file), (match.groups?.spec ?? '').replace(/\.js$/, '.ts')),
  );
  return imports.some(imported => usesProxy(imported, depth - 1));
};
// biome-ignore lint/suspicious/noMisplacedAssertion: reads which file runs, asserts nothing.
const { testPath } = expect.getState();
const noProxy = new Proxy({} as TestProxy, {
  get: () => {
    throw new Error(`${testPath} uses no proxy helper by name, so setup.ts started no proxy`);
  },
});
const proxy =
  testPath === undefined || usesProxy(testPath)
    ? await startProxy({
        mode: (process.env.NETWORK ?? 'replay') as Mode,
        recordings: fileURLToPath(new URL('./docker/recordings', import.meta.url)),
        refuse: offPath,
      })
    : noProxy;
// #1396: a spec fails on any GitHub request that came around packages/gh, or read off the event path unlisted.
afterEach(() => {
  const refused = proxy === noProxy ? [] : proxy.refused();
  if (refused.length > 0) {
    throw new Error(`the test proxy refused (tests/request-paths.ts):\n${refused.join('\n')}`);
  }
});
afterAll(() => (proxy === noProxy ? undefined : proxy.stop()));
// An absolute path is a fixture folder the test built itself.
const fixtures = (fixture: string) => (path.isAbsolute(fixture) ? fixture : fileURLToPath(new URL(`./fixtures/${fixture}`, import.meta.url)));

// Each proxy env's session and fixture, so a loop started on that env answers from the same fixture (#1159).
const sessions = new Map<string, { id: string; fixture: string }>();
// The spec's session id to its loop's, and the runtime folders a loop already serves.
const loops = new Map<string, string>();
const served = new Set<string>();
// Each spec loop's restart, by its spec's session and by the journal file its mod follows.
const restarts = new Map<string, () => void>();

const proxyEnv = (fixture: string, log?: string) => {
  const dir = fixtures(fixture);
  const { id, env } = proxy.session(dir, log);
  sessions.set(env.HTTPS_PROXY ?? '', { id, fixture: dir });
  const loop = loops.get(id);
  if (loop !== undefined) {
    proxy.session(dir, loop);
    githubChanged(id);
  }
  return env;
};

// For code that runs in the test's own process: pass `session.fetch` to it, read `session.requests`.
const proxySession = (fixture: string) => proxy.session(fixtures(fixture));

// tf takes about 4s to start on a loaded CI runner, so curtaincall's 5s default is too tight.
const waitForStatus = async (term: Terminal, status: RegExp | string) => {
  await expectTerminal(term.getByText(status)).toBeVisible({ timeout: 15_000 });
  return term;
};

// The status row always ends in the release button.
const statusRow = /\srelease(?: due)?\s*$/;

// tf's status before its first state read, in status-row.ts's words. The emoji's cell width changes the gap after it.
const checking = new RegExp(label('…', undefined, []).split(' ').join('\\s+'));

// A repo of the test's own, since tf makes worktrees for its agents in the repo it runs in.
// origin names the repo the fixture answers for, as tf reads it, but https is off, so a pull fails at once instead of fetching.
const gitRepo = (repo = 'thekevinscott/twilightfactory') => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-repo-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'protocol.https.allow', 'never');
  git('remote', 'add', 'origin', `https://github.com/${repo}.git`);
  git('commit', '-q', '--allow-empty', '-m', 'init');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  return dir;
};

// Each open pull request's head, one commit past main on origin, as a fetch would leave it: tf makes a resolver's
// worktree on it (#726).
const fetchHeads = (cwd: string, dir: string) => {
  const repos = path.join(dir, 'api.github.com', 'repos');
  if (!existsSync(repos)) {
    return;
  }
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const lists = readdirSync(repos)
    .flatMap(owner => readdirSync(path.join(repos, owner)).map(name => path.join(repos, owner, name)))
    .flatMap(repo =>
      readdirSync(repo)
        .filter(file => /^pulls(?:@\d+)?\.json$/.test(file))
        .map(file => path.join(repo, file)),
    );
  const heads = new Set(
    lists.flatMap(file => {
      const pulls: unknown = JSON.parse(readFileSync(file, 'utf8'));
      return Array.isArray(pulls) ? pulls.flatMap(pr => (typeof pr?.head?.ref === 'string' ? [pr.head.ref as string] : [])) : [];
    }),
  );
  for (const head of heads) {
    if (head === 'main') {
      continue;
    }
    try {
      const commit = git('-c', 'user.name=tf', '-c', 'user.email=tf@example.com', 'commit-tree', 'origin/main^{tree}', '-p', 'origin/main', '-m', head);
      git('update-ref', `refs/remotes/origin/${head}`, commit, '');
    } catch {
      // Already there, or not a repo of the test's own with an origin/main.
    }
  }
};

// curtaincall has no cwd option, so `cwd` goes through `env -C`.
// Returns once the status has left `checking`, so a spec's first assertion does not also wait out tf's GitHub startup.
const startTf = async (terminal: TerminalFactory, { fixture, log, env = {}, cols, rows, cwd = gitRepo() }: StartOptions) => {
  fetchHeads(cwd, fixtures(fixture));
  const session = proxy.session(fixtures(fixture), log);
  const command = ['env', '-C', cwd, ...cli, 'pi'];
  const term = launch(terminal, command, session, { env, cols, rows });
  await waitForStatus(term, statusRow);
  await expectTerminal(term.getByText(checking)).notToBeVisible({ timeout: 15_000 });
  return { term, log: session.id, cwd };
};

const requestLog = (log: string) => proxy.session(undefined, log).requests;

// A runtime folder of a spec's own. `tf run` keeps its socket there, keyed by repo, so loops of specs running at once on
// the same fixture repo would find each other's socket and exit (#1920).
const runtimeDir = () => mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));

const HOUR_MS = String(60 * 60 * 1000);

// Only tf's loop reads GitHub, so `tf state` and `tf status` need one to ask (#1159). This is `tf run` in `cwd` on the
// fixture of `env`'s proxy session, logging in a session of its own: the spec's log keeps only what the commands send,
// and `loopLog` names the loop's. Its machines watch hourly, so they run once, unless `watch` says how often the loop
// polls GitHub, for a spec whose loop must see its fixture change. Returns `env` with the runtime folder
// the commands find the loop's socket in, once the socket listens. Outside a repository there is no loop to start.
const startLoop = <Env extends Record<string, string | undefined>>(cwd: string, env: Env, { watch = HOUR_MS } = {}) => {
  // Never the machine's own, where a real loop may listen.
  const own = env.XDG_RUNTIME_DIR === process.env.XDG_RUNTIME_DIR ? undefined : env.XDG_RUNTIME_DIR;
  const runtime = own ?? runtimeDir();
  const spec = sessions.get(env.HTTPS_PROXY ?? '');
  const shared = { ...env, XDG_RUNTIME_DIR: runtime };
  if (spec === undefined || served.has(runtime) || !existsSync(path.join(cwd, '.git'))) {
    return shared;
  }
  served.add(runtime);
  const session = proxy.session(spec.fixture);
  if (!loops.has(spec.id)) {
    loops.set(spec.id, session.id);
  }
  const loopEnv = { ...process.env, ...shared, ...session.env, TF_WATCH_MS: watch, TF_REFRESH_MS: HOUR_MS, TF_POLL_MS: HOUR_MS };
  const sockets = path.join(runtime, 'twilightfactory');
  // Synchronous, so a sync caller can wait too. The socket needs only git, not the proxy this blocks.
  const wait = 'for _ in $(seq 150); do ls "$1"/*.sock >/dev/null 2>&1 && exit 0; sleep 0.1; done; exit 1';
  // Waits until the port has `$2` listeners, such as `-ge 2`: loops share it while one hands it to the next (#2415).
  const listeners =
    '[ -r /proc/net/tcp ] || exit 0; for _ in $(seq 150); do n=$(grep -c " 0100007F:$1 00000000:0000 0A " /proc/net/tcp); [ "$n" $2 ] && exit 0; sleep 0.1; done; exit 1';
  // The first loop's socket names the port the review site reads, and each later loop serves that port too.
  let port: number | undefined;
  // A new loop listens in a runtime folder of its own, beside the old one, and shares its port. Once both answer, its
  // socket is hard-linked and renamed over the commands' one and the old loop's own, so a read finds the old loop or
  // the new one, never no file. The old loop sees its socket taken and lets go of the port (#2415).
  const begin = (previous?: string) => {
    const loopRuntime = previous === undefined ? runtime : runtimeDir();
    const listening = path.join(loopRuntime, 'twilightfactory');
    const portEnv = port === undefined ? {} : { TF_LOOP_PORT: String(port) };
    const loop = spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env: { ...loopEnv, ...portEnv, XDG_RUNTIME_DIR: loopRuntime }, stdio: 'ignore' });
    spawnSync('sh', ['-c', wait, 'sh', listening]);
    const [file] = existsSync(listening) ? readdirSync(listening).filter(name => name.endsWith('.sock')) : [];
    if (file === undefined) {
      return { loop, socket: undefined };
    }
    const socket = path.join(listening, file);
    port ??= portFor(socket);
    const hex = port.toString(16).toUpperCase().padStart(4, '0');
    spawnSync('sh', ['-c', listeners, 'sh', hex, `-ge ${previous === undefined ? 1 : 2}`]);
    const targets = new Set([path.join(sockets, file), previous ?? socket]).difference(new Set([socket]));
    for (const target of targets) {
      const staged = `${target}.next`;
      rmSync(staged, { force: true });
      linkSync(socket, staged);
      renameSync(staged, target);
    }
    if (previous !== undefined) {
      spawnSync('sh', ['-c', listeners, 'sh', hex, '-le 1']);
    }
    return { loop, socket };
  };
  const running = [begin()];
  onTestFinished(() => {
    for (const { loop } of running) {
      loop.kill('SIGKILL');
    }
  });
  // The loop reads the state only when its own hourly watch sees GitHub change, and a screen's read sends nothing
  // (#1391). So a spec that changes GitHub starts a new loop, which reads the fixture the spec switched to. The old one
  // lives on a while, so a read the mod already sent it still gets its answer.
  const restart = () => {
    const old = running.at(-1);
    running.push(begin(old?.socket));
    setTimeout(() => old?.loop.kill('SIGKILL'), 10_000).unref();
  };
  restarts.set(spec.id, restart);
  if (env.TF_JOURNAL !== undefined) {
    restarts.set(env.TF_JOURNAL, restart);
  }
  return shared;
};

// A spec says GitHub changed: by a new fixture for its session, or a `changed:` line in the journal its mod follows.
// Returns once the loop that saw the change answers.
const githubChanged = (key: string) => restarts.get(key)?.();

const loopLog = (log: string) => loops.get(log) ?? log;

// Pass `log` to startTf; `next` resolves on the first matching request as it arrives.
const proxyRequests = async () => {
  const session = proxy.session();
  return { log: session.id, next: session.next };
};

const helpers = { cli, gitRepo, proxyEnv, proxySession, startTf, waitForStatus, requestLog, proxyRequests, startLoop, loopLog, githubChanged, runtimeDir };
Object.assign(globalThis, helpers);

declare global {
  var cli: typeof helpers.cli;
  var gitRepo: typeof helpers.gitRepo;
  var proxyEnv: typeof helpers.proxyEnv;
  var proxySession: typeof helpers.proxySession;
  var startTf: typeof helpers.startTf;
  var waitForStatus: typeof helpers.waitForStatus;
  var requestLog: typeof helpers.requestLog;
  var proxyRequests: typeof helpers.proxyRequests;
  var startLoop: typeof helpers.startLoop;
  var loopLog: typeof helpers.loopLog;
  var githubChanged: typeof helpers.githubChanged;
  var runtimeDir: typeof helpers.runtimeDir;
}
