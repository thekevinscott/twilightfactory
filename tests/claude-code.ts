import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, createWriteStream, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect as expectTerminal } from 'curtaincall';
import { createTerminalFactory, type TerminalFactory } from 'curtaincall/vitest';
import { afterAll, beforeAll, beforeEach, onTestFinished, vi } from 'vitest';

// The version is pinned in package.json; the binary comes in the package for this platform.
const packageJson = createRequire(import.meta.url).resolve('@anthropic-ai/claude-code/package.json');
const binary = createRequire(packageJson).resolve(`@anthropic-ai/claude-code-${process.platform}-${process.arch}/claude`);

export const claudeVersion: string = JSON.parse(readFileSync(packageJson, 'utf8')).version;

// Never sent anywhere the proxy doesn't answer. Claude Code asks to approve a key by its last 20 characters.
const API_KEY = 'sk-ant-spec-00000000000000000000';

// Against Anthropic's own host, Claude Code waits at a blank screen for its managed settings, retrying for
// about 16s when the fetch fails. Any other host skips that fetch.
const API_URL = 'https://anthropic.test';

// A config folder of the test's own with first-run setup, the key and the folder's trust already answered,
// so Claude Code starts at its prompt with no login and no dialog. The auto mode notice is marked seen: it grows from
// one row to four mid-test on a loaded runner, and the pane then has no room to grow for an expanded epic (#3604).
const configDir = (cwd: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-claude-config-'));
  const config = {
    hasCompletedOnboarding: true,
    hasSeenAutoDefaultNotice: true,
    theme: 'dark',
    customApiKeyResponses: { approved: [API_KEY.slice(-20)], rejected: [] },
    projects: { [cwd]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
  };
  writeFileSync(path.join(dir, '.claude.json'), JSON.stringify(config));
  return dir;
};

// tf's mod starts tf's loop with systemd-run and reads its journal. A spec must never reach the real ones: the loop would run
// against GitHub itself. This one appends its arguments to $TF_SYSTEMD_LOG when that is set, one per line,
// each call ended by an empty line. Its systemctl lists every tf-session unit in that log as running, says the
// loop started at $TF_LOOP_STARTED (seconds since the epoch) when that is set, and logs a stop, start, reload or environment change as systemd-run does.
// With $TF_LOOP_LOADED set, the loop's unit exited but stays loaded, so systemd-run refuses its name.
const STUBS = {
  'systemd-run':
    '#!/bin/sh\nif [ -n "$TF_SYSTEMD_LOG" ]; then printf \'%s\\n\' "$@" "" >> "$TF_SYSTEMD_LOG"; fi\ncase "$*" in *--unit=tf-run-*) [ -n "$TF_LOOP_LOADED" ] && echo "Failed to start transient service unit: Unit already loaded" >&2 && exit 1;; esac\nexit 0\n',
  systemctl:
    '#!/bin/sh\ncase "$2" in\nshow) [ -n "$TF_LOOP_STARTED" ] && echo "@$TF_LOOP_STARTED"; exit 0;;\nstop|start|daemon-reload|set-environment|unset-environment) [ -n "$TF_SYSTEMD_LOG" ] && printf \'%s\\n\' "$@" "" >> "$TF_SYSTEMD_LOG"; exit 0;;\nesac\nif [ -e "$TF_SYSTEMD_LOG" ]; then sed -n \'s/^--unit=\\(tf-session-.*\\)$/\\1.service loaded active running/p\' "$TF_SYSTEMD_LOG"; fi\n',
};

export const stubBin = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-claude-bin-'));
  for (const [name, script] of Object.entries(STUBS)) {
    writeFileSync(path.join(dir, name), script);
    chmodSync(path.join(dir, name), 0o755);
  }
  // The mod follows the loop's journal. This one prints $TF_JOURNAL, when set, for the repository's unit, then
  // waits, as `journalctl -f` does.
  const journal = path.join(dir, 'journalctl');
  writeFileSync(journal, '#!/bin/sh\ncase "$*" in *tf-run-*) [ -n "$TF_JOURNAL" ] && cat "$TF_JOURNAL";; esac\nexec sleep 60\n');
  chmodSync(journal, 0o755);
  return dir;
};

// The loop's journal as a pipe the spec writes to line by line, for the stub journalctl's $TF_JOURNAL. The mod reads
// GitHub only when a line says it changed (#749).
export const loopJournal = () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'tf-journal-')), 'journal');
  execFileSync('mkfifo', [file]);
  const stream = createWriteStream(file);
  whenDone(() => {
    stream.end();
  });
  // The loop writes `changed:` once it has read the change, so the spec's loop reads GitHub before the mod hears it.
  const write = (line: string) => {
    if (/^(?:main|changed): /.test(line)) {
      githubChanged(file);
    }
    return stream.write(`${line}\n`);
  };
  // Says GitHub changed, then waits until `reads`, which counts a request each refresh makes, has grown; `times` over.
  const refreshes = async (reads: () => number, times: number, tries = 150): Promise<void> => {
    if (times === 0) {
      return;
    }
    const seen = reads();
    write('changed: issues');
    await answered(() => reads() > seen, tries);
    if (reads() === seen) {
      throw new Error('the mod did not refresh on a changed line');
    }
    return refreshes(reads, times - 1, tries);
  };
  return { file, write, refreshes };
};

// Each clock tick of the mod asks systemd for tf's loop, so with $TF_SYSTEMD_LOG set this counts the ticks.
export const clockTicks = (log: string) => systemdCalls(log).filter(call => call.some(arg => arg.startsWith('--unit=tf-run-'))).length;

// Every call the stub systemd-run logged, each as its argument list.
export const systemdCalls = (log: string): string[][] =>
  existsSync(log)
    ? readFileSync(log, 'utf8')
        .split('\n\n')
        .filter(Boolean)
        .map(call => call.split('\n'))
    : [];

interface StartOptions {
  mod: string;
  env: Record<string, string>;
  // A pane a mod opens unasked is seated only in a wide terminal.
  cols?: number;
  cwd?: string;
  // The name Claude Code runs under, as a spare Claude Code keeps warm runs as `claude bg-spare`.
  argv0?: string;
  // The name of the process Claude Code runs under, as a background job runs under `claude bg-pty-host`.
  parent?: string;
  // How often the spec's loop polls GitHub, in ms, when it must see the fixture change.
  loopWatch?: string;
  // Runs Claude Code on one core beside busy loops, as a loaded runner starves it (#2855).
  loaded?: boolean;
  // Claude Code's debug log, where the mod's debug lines go, such as its mark once it has drawn a state read (#3681).
  debugFile?: string;
}

const LOAD_CORE = '0';
const BURNERS = 3;

// Busy loops on the core Claude Code is pinned to, stopped when the test ends.
const burnCore = () => {
  for (let burner = 0; burner < BURNERS; burner += 1) {
    const child = spawn('taskset', ['-c', LOAD_CORE, process.execPath, '-e', 'for(;;){}'], { stdio: 'ignore' });
    onTestFinished(() => {
      child.kill('SIGKILL');
    });
  }
};

const command = (args: string[], argv0?: string, parent?: string, loaded?: boolean): string[] => {
  if (loaded) {
    return ['taskset', '-c', LOAD_CORE, ...command(args, argv0, parent)];
  }
  if (parent) {
    return ['bash', '-c', `'exec -a "${parent}" bash -c "${[binary, ...args].join(' ')}; exit"'`];
  }
  if (argv0) {
    return ['bash', '-c', `'exec -a "${argv0}" ${[binary, ...args].join(' ')}'`];
  }
  return [binary, ...args];
};

// Claude Code drops a click on a Button mounted under 300 ms ago (its mountSettleMs), as meant for what was drawn there
// before. A Button mounts before it shows, so 300 ms after the spec saw it is always past that.
export const clickable = (seenAt: number) => sleep(Math.max(0, seenAt + 300 - Date.now()));

const KEY_GAP_MS = 100;

// Two writes in a row can reach Claude Code in one read, and then neither key raises the mod's ui.key hooks: Left and
// Enter on an epic came through only about half the time. Writes sent closer than KEY_GAP_MS apart are held back to it,
// as a person's keys arrive; a write with none before it still goes at once. `gapMs` holds one write back less (#2855).
const spaced = <Term extends { write: (text: string) => void }>(term: Term) => {
  const write = term.write.bind(term);
  let last = Number.NEGATIVE_INFINITY;
  const spacedWrite = (text: string, gapMs = KEY_GAP_MS) => {
    const now = Date.now();
    const at = Math.max(now, last + gapMs);
    last = at;
    if (at === now) {
      write(text);
    } else {
      setTimeout(() => write(text), at - now);
    }
  };
  term.write = spacedWrite;
  return term as Term & { write: typeof spacedWrite };
};

// `env` is the proxy session's, so every request Claude Code makes is answered and logged by the test's proxy. In a
// repository, a loop of the spec's own answers the mod's `tf state` (#1159).
export const startClaude = (
  terminal: TerminalFactory,
  { mod, env, cols = 120, cwd = mkdtempSync(path.join(tmpdir(), 'tf-claude-cwd-')), argv0, parent, loopWatch, loaded, debugFile }: StartOptions,
) => {
  if (loaded) {
    burnCore();
  }
  // A runtime folder of its own, so the mod never asks a real tf loop. The stub systemd logs the session's unit, so
  // the loop lets the mod write as the one session in the repository.
  const systemd = env.TF_SYSTEMD_LOG ?? path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const shared = startLoop(cwd, { TF_SYSTEMD_LOG: systemd, ...env, PATH: `${stubBin()}:${env.PATH ?? process.env.PATH}` }, { watch: loopWatch });
  return spaced(
    terminal(['env', '-C', cwd, ...command(['--plugin-dir', mod, ...(debugFile ? ['--debug-file', debugFile] : [])], argv0, parent, loaded)].join(' '), {
      cols,
      rows: 40,
      env: { ...shared, CLAUDE_CONFIG_DIR: configDir(cwd), ANTHROPIC_API_KEY: API_KEY, ANTHROPIC_BASE_URL: API_URL },
    }),
  );
};

// One Claude Code session for a whole spec file, started before its tests and ended after them, since each start costs
// about 1.5 s (#2933). `start` gets a terminal factory that outlives every test; each test must leave the session as it
// found it. Read the session with the returned function from inside a test; after a test that read it fails, it is a new one.
export const claudeSession = <Session>(start: (terminal: TerminalFactory) => Promise<Session>) => {
  const terminals: Parameters<typeof createTerminalFactory>[0] = [];
  let session: Session | undefined;
  // Whether the running test read the session, and the test that ran before it.
  let read = false;
  let previous: { result?: { state: string } } | undefined;
  const begin = () =>
    forFile(async () => {
      session = await start(createTerminalFactory(terminals));
    });
  beforeAll(begin, 40_000);
  // A test that failed may leave the session broken, with its pane gone or its keys held, and every test after it then
  // failed too. The next test gets a new session, so one miss stays one failure (#3295).
  beforeEach(async ({ task }) => {
    const broken = read && previous?.result?.state === 'fail';
    read = false;
    previous = task;
    if (!broken) {
      return;
    }
    session = undefined;
    for (const term of terminals.splice(0)) {
      await term.kill();
    }
    await begin();
  }, 40_000);
  afterAll(async () => {
    for (const term of terminals) {
      await term.kill();
    }
  });
  return () => {
    if (session === undefined) {
      throw new Error('the file has no Claude Code session: its beforeAll failed');
    }
    read = true;
    return session;
  };
};

// Gives up quietly after `tries` polls; the caller says what failed.
const answered = (ready: () => boolean, tries = 150) =>
  vi
    .waitFor(
      () => {
        if (!ready()) {
          throw new Error('not yet');
        }
      },
      { timeout: tries * 100, interval: 100 },
    )
    .catch(() => undefined);

interface ReadOnlyOptions {
  mod: string;
  fixture: string;
  cwd?: string;
  env?: Record<string, string>;
}

// tf's mod in a Claude Code session that isn't the active one: tf's loop answers that pid 1, an older session in
// the repository, writes. The loop reads the fixture from its own proxy session, so `log` holds only the mod's requests,
// and `loopLog(log)` the loop's. `systemd` logs each refresh's start of the loop (clockTicks).
export const startReadOnly = async (terminal: TerminalFactory, { mod, fixture, cwd = gitRepo(), env = {} }: ReadOnlyOptions) => {
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  writeFileSync(systemd, '--user\n--unit=tf-session-thekevinscott-twilightfactory-1\n\n');
  const shared = { TF_SYSTEMD_LOG: systemd, XDG_RUNTIME_DIR: mkdtempSync(path.join(tmpdir(), 'tf-runtime-')) };
  const requests = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv(fixture, requests.log), GH_TOKEN: 'gho_mod', ...shared, ...env }, cols: 160, cwd });
  await expectTerminal(term.getByText('read-only: another session is active')).toBeVisible({ timeout: 20_000 });
  return { term, cwd, systemd, ...requests };
};

interface Request {
  method: string;
  url: string;
  body: string;
}

// A GraphQL query is a POST too; only a mutation writes.
export const isGithubWrite = ({ method, url, body }: Request) =>
  url.includes('api.github.com') && method !== 'GET' && !(url.endsWith('/graphql') && !body.includes('mutation'));
