import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal, Terminal } from 'curtaincall';
import type { TerminalFactory } from 'curtaincall/vitest';
import { launch, type Mode, type Proxy as TestProxy, startProxy } from 'test-proxy';
import { afterAll, afterEach, expect, onTestFinished } from 'vitest';
import { handOver, harnessPort, listeners } from './loop-swap.ts';
import { label } from '../packages/twilight-factory/src/status-row.ts';
import { copied } from './fixture-copy.ts';
import { retire } from './loop-retire.ts';
import * as origins from './origin-repo.ts';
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

// tf spaces its GitHub writes and queries a second apart. Specs answer from a local proxy, so that wait was most of many
// specs' time (#2748). Budgets keep tf's own spacing.
if (process.env.SUITE !== 'budget') {
  process.env.TF_GITHUB_LINE_MS ??= '1';
}

const cli = ['node', fileURLToPath(new URL('../packages/twilight-factory/dist/cli.js', import.meta.url))];

// The proxy makes a CA key on start, about 160ms a file, so only files that use it start it (#274).
// A file counts when it, or a file it imports by relative path up to two deep, names a helper below.
const usesProxy = (file: string, depth = 2): boolean => {
  const source = readFileSync(file, 'utf8');
  if (/\b(?:startTf|runTf|proxyEnv|proxySession|proxyReset|requestLog|proxyRequests|startLoop|loopLog)\b/.test(source)) {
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

// What a helper started outside a test, as in a file's beforeAll, lives until the file ends (#2933).
const fileDone: (() => void | Promise<void>)[] = [];
let fileScoped = 0;
const whenDone = (done: () => void | Promise<void>) => {
  if (fileScoped > 0) {
    fileDone.push(done);
    return;
  }
  try {
    onTestFinished(done);
  } catch {
    fileDone.push(done);
  }
};
afterAll(async () => {
  for (const done of fileDone.splice(0)) {
    await done();
  }
});
// Runs `start` so what it starts lives until the file ends, as from a beforeAll, even from a test's own hooks (#3295).
const forFile = async <Started>(start: () => Promise<Started>) => {
  fileScoped += 1;
  try {
    return await start();
  } finally {
    fileScoped -= 1;
  }
};
// An absolute path is a fixture folder the test built itself.
const fixtures = (fixture: string) => (path.isAbsolute(fixture) ? fixture : fileURLToPath(new URL(`./fixtures/${fixture}`, import.meta.url)));

// Each proxy env's session and fixture, so a loop started on that env answers from the same fixture (#1159).
const sessions = new Map<string, { id: string; fixture: string }>();
// The spec's session id to its loop's, and the runtime folders a loop already serves.
const loops = new Map<string, string>();
const served = new Set<string>();
// Each spec loop's restart, by its spec's session and by the journal file its mod follows.
const restarts = new Map<string, () => Promise<void>>();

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

// Points a session at the next test's fixture and forgets its requests, for a loop shared by a file's tests (#3669).
const proxyReset = (log: string, fixture: string) => {
  proxy.session(fixtures(fixture), log).reset();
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
const gitRepo = (repo = 'thekevinscott/twilightfactory') => copied(`git:${repo}`, 'tf-repo-', () => buildGitRepo(repo)).dir;

const buildGitRepo = (repo: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-repo-template-'));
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

// tf's loop with no screen, for specs that watch only what it sends GitHub and pushes, not what it shows. A screen costs
// about 1.8s to start (#2921). In a runtime folder of its own unless `env` names one, so loops of specs running at once
// never find each other's socket (#1920).
// `ticks` counts the ticks a machine has finished, from the loop's own tick lines (#2757).
const runTf = ({ fixture, log, env = {}, cwd = gitRepo() }: Omit<StartOptions, 'cols' | 'rows'>) => {
  fetchHeads(cwd, fixtures(fixture));
  const session = proxy.session(fixtures(fixture), log);
  const loop = spawn(cli[0], [...cli.slice(1), 'run', '--ticks'], {
    cwd,
    env: { ...process.env, XDG_RUNTIME_DIR: runtimeDir(), ...session.env, ...env },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  let output = '';
  loop.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  onTestFinished(() => {
    loop.kill('SIGKILL');
  });
  const ticks = (machine = 'train') => output.match(new RegExp(`^tick: ${machine} \\d+$`, 'gm'))?.length ?? 0;
  return { log: session.id, cwd, ticks };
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
  // Every loop serves the port the commands' socket names, which the review site reads, and shares it (#2415).
  let port = harnessPort(cwd, sockets);
  // A new loop listens in a runtime folder of its own, beside the old one, and shares its port. Once both answer, its
  // socket is hard-linked and renamed over the commands' one and the old loop's own, so a read finds the old loop or
  // the new one, never no file. The old loop sees its socket taken and lets go of the port (#2415).
  const begin = (previous?: string) => {
    const loopRuntime = previous === undefined ? runtime : runtimeDir();
    const portEnv = port === undefined ? {} : { TF_LOOP_PORT: String(port) };
    const live = previous !== undefined && (port === undefined || listeners(port) !== 0);
    const loop = spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env: { ...loopEnv, ...portEnv, XDG_RUNTIME_DIR: loopRuntime }, stdio: 'ignore' });
    const { socket, port: loopPort } = handOver(path.join(loopRuntime, 'twilightfactory'), sockets, previous, port, live);
    port = loopPort;
    return { loop, socket };
  };
  const running = [begin()];
  whenDone(() => {
    for (const { loop } of running) {
      loop.kill('SIGKILL');
    }
  });
  // The loop reads the state only when its own hourly watch sees GitHub change, and a screen's read sends nothing
  // (#1391). So a spec that changes GitHub starts a new loop, which reads the fixture the spec switched to. The old one
  // takes no socket back while the new one answers on it (#1635, #2298). It answers the reads it already took, such as
  // the mod's, and exits; the returned promise settles once it has (#2301).
  const restart = () => {
    const old = running.at(-1);
    running.push(begin(old?.socket));
    return old === undefined ? Promise.resolve() : retire(old.loop, old.socket === undefined ? sockets : path.dirname(old.socket));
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

const helpers = {
  cli,
  gitRepo,
  originRepo: origins.originRepo,
  proxyEnv,
  proxySession,
  proxyReset,
  startTf,
  runTf,
  waitForStatus,
  requestLog,
  proxyRequests,
  startLoop,
  loopLog,
  githubChanged,
  runtimeDir,
  whenDone,
  forFile,
};
Object.assign(globalThis, helpers);

declare global {
  var cli: typeof helpers.cli;
  var gitRepo: typeof helpers.gitRepo;
  var originRepo: typeof helpers.originRepo;
  var proxyEnv: typeof helpers.proxyEnv;
  var proxySession: typeof helpers.proxySession;
  var proxyReset: typeof helpers.proxyReset;
  var startTf: typeof helpers.startTf;
  var runTf: typeof helpers.runTf;
  var waitForStatus: typeof helpers.waitForStatus;
  var requestLog: typeof helpers.requestLog;
  var proxyRequests: typeof helpers.proxyRequests;
  var startLoop: typeof helpers.startLoop;
  var loopLog: typeof helpers.loopLog;
  var githubChanged: typeof helpers.githubChanged;
  var runtimeDir: typeof helpers.runtimeDir;
  var whenDone: typeof helpers.whenDone;
  var forFile: typeof helpers.forFile;
}
