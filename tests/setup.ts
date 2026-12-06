import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal, Terminal } from 'curtaincall';
import type { TerminalFactory } from 'curtaincall/vitest';
import { launch, type Mode, type Proxy as TestProxy, startProxy } from 'test-proxy';
import { afterAll, expect } from 'vitest';
import { label } from '../packages/twilight-factory/src/status-row.ts';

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
  if (/\b(?:startTf|proxyEnv|proxySession|requestLog|proxyRequests)\b/.test(source)) { return true; }
  if (depth === 0) { return false; }
  const imports = [...source.matchAll(/from '(?<spec>\.{1,2}\/[^']+)'/g)].map(match => path.resolve(path.dirname(file), (match.groups?.spec ?? '').replace(/\.js$/, '.ts')));
  return imports.some(imported => usesProxy(imported, depth - 1));
};
// biome-ignore lint/suspicious/noMisplacedAssertion: reads which file runs, asserts nothing.
const { testPath } = expect.getState();
const noProxy = new Proxy({} as TestProxy, {
  get: () => {
    throw new Error(`${testPath} uses no proxy helper by name, so setup.ts started no proxy`);
  },
});
const proxy = testPath === undefined || usesProxy(testPath)
  ? await startProxy({
    mode: (process.env.NETWORK ?? 'replay') as Mode,
    recordings: fileURLToPath(new URL('./docker/recordings', import.meta.url)),
  })
  : noProxy;
afterAll(() => (proxy === noProxy ? undefined : proxy.stop()));
// An absolute path is a fixture folder the test built itself.
const fixtures = (fixture: string) => (path.isAbsolute(fixture) ? fixture : fileURLToPath(new URL(`./fixtures/${fixture}`, import.meta.url)));

const proxyEnv = (fixture: string, log?: string) => proxy.session(fixtures(fixture), log).env;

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
  if (!existsSync(repos)) { return; }
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const lists = readdirSync(repos).flatMap(owner => readdirSync(path.join(repos, owner)).map(name => path.join(repos, owner, name)))
    .flatMap(repo => readdirSync(repo).filter(file => /^pulls(?:@\d+)?\.json$/.test(file)).map(file => path.join(repo, file)));
  const heads = new Set(lists.flatMap(file => {
    const pulls: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(pulls) ? pulls.flatMap(pr => (typeof pr?.head?.ref === 'string' ? [pr.head.ref as string] : [])) : [];
  }));
  for (const head of heads) {
    if (head === 'main') { continue; }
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

// Pass `log` to startTf; `next` resolves on the first matching request as it arrives.
const proxyRequests = async () => {
  const session = proxy.session();
  return { log: session.id, next: session.next };
};

const helpers = { cli, gitRepo, proxyEnv, proxySession, startTf, waitForStatus, requestLog, proxyRequests };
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
}
