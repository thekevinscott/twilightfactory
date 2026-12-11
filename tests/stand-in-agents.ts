import { type ChildProcess, execFile, execFileSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { onTestFinished } from 'vitest';

// A stand-in for Claude Code and tf's mod: it runs `tf run`, reads the agent requests the loop prints for the mod, and
// carries them out as the mod would, with a plain process for each subagent. A spec sees from outside which agents tf
// starts and stops, and the task each start carries (#2377).

export interface StartedAgent {
  // `issue #N`, `pr #N` or `agent <name>`, as the mod names the subagent.
  name: string;
  dir: string;
  // What `tf prompt` printed for the start.
  task: string;
}

interface StartRequest {
  kind: 'issue' | 'pr' | 'agent';
  number?: number;
  name?: string;
  dir: string;
  stateFile: string;
  seen?: string;
}

interface Options {
  // How often the loop ticks and polls GitHub, in ms.
  every?: number;
}

const START = /^agent: start (?<json>\{.*\})$/;
const STOP = /^agent: stop (?<json>\{.*\})$/;

const nameOf = (request: StartRequest) => (request.kind === 'agent' ? `agent ${request.name}` : `${request.kind} #${request.number}`);
const targetOf = (request: StartRequest) => (request.kind === 'agent' ? (request.name ?? '') : String(request.number));

const readState = (file: string): Record<string, unknown> => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
};

// `env` carries the spec's proxy session, so a later `proxyEnv` on the same log switches the fixture the loop reads.
export const standInAgents = (cwd: string, env: Record<string, string | undefined>, { every = 500 }: Options = {}) => {
  const loopEnv = {
    ...process.env,
    ...env,
    XDG_RUNTIME_DIR: runtimeDir(),
    TF_WATCH_MS: String(every),
    TF_REFRESH_MS: String(every),
    TF_POLL_MS: String(every),
  };
  const started: StartedAgent[] = [];
  const stopped: string[] = [];
  const live = new Map<string, ChildProcess>();
  const starting = new Set<string>();

  const start = async (request: StartRequest) => {
    const name = nameOf(request);
    if (live.has(name) || starting.has(name)) {
      return;
    }
    starting.add(name);
    try {
      const { stdout: task } = await promisify(execFile)(cli[0], [...cli.slice(1), 'prompt', request.kind, targetOf(request)], {
        cwd,
        env: loopEnv,
        encoding: 'utf8',
      }).catch(() => ({ stdout: '' }));
      // With no task, the mod starts nothing and tf asks again on a later tick.
      if (!task) {
        return;
      }
      const agent = spawn('sleep', ['600'], { stdio: 'ignore' });
      live.set(name, agent);
      agent.on('exit', () => {
        live.delete(name);
        // As the mod does for a subagent that ends without an answer: its pid goes, so tf sees it is not alive.
        const state = readState(request.stateFile);
        if (state.pid === agent.pid) {
          const { pid: _, ...rest } = state;
          writeFileSync(request.stateFile, `${JSON.stringify(rest)}\n`);
        }
      });
      const { refusal: _r, finished: _f, ...state } = readState(request.stateFile);
      writeFileSync(
        request.stateFile,
        `${JSON.stringify({ ...state, state: 'working', pid: agent.pid, agent: name, ...(request.seen === undefined ? {} : { seen: request.seen }) })}\n`,
      );
      started.push({ name, dir: request.dir, task });
    } finally {
      starting.delete(name);
    }
  };

  const stop = (name: string) => {
    stopped.push(name);
    live.get(name)?.kill('SIGKILL');
  };

  const loop = spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env: loopEnv, stdio: ['ignore', 'pipe', 'ignore'] });
  createInterface({ input: loop.stdout }).on('line', line => {
    const begin = START.exec(line)?.groups?.json;
    const end = STOP.exec(line)?.groups?.json;
    if (begin !== undefined) {
      void start(JSON.parse(begin) as StartRequest);
    } else if (end !== undefined) {
      stop((JSON.parse(end) as { name: string }).name);
    }
  });
  onTestFinished(() => {
    loop.kill('SIGKILL');
    for (const agent of live.values()) {
      agent.kill('SIGKILL');
    }
  });

  return {
    started,
    stopped,
    // Whether the stand-in for this name still runs.
    // A killed one counts as stopped at once: its exit event can land after the spec sees the stop.
    running: (name: string) => live.get(name)?.killed === false,
    // Runs a tf command, such as `tf set`, against this loop.
    tf: (...args: string[]) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, env: loopEnv, encoding: 'utf8' }),
  };
};

// A pull request's head branch on origin, one commit past main, as a fetch would leave it: tf makes the pull request's
// agent's worktree on it.
export const remoteBranch = (cwd: string, branch: string) => {
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
  git('update-ref', `refs/remotes/origin/${branch}`, git('commit-tree', 'origin/main^{tree}', '-p', 'origin/main', '-m', branch));
};
