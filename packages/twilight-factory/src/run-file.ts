import { type ChildProcessByStdio, execFile, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

interface Options {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  input?: string;
}
interface Output<Out> {
  stdout: Out;
  stderr: string;
}
type Failure = Error & { code: number | string; stdout: unknown; stderr: string; cmd: string };

// Starting a process copies its parent's memory map and blocks the parent's thread meanwhile: about 12 ms at the
// loop's 1 GB, paid on every git read (#3697). So the loop starts its processes from one long-lived sh of a few MB,
// which takes each command on stdin, runs it in the background and prints its id and exit status (#3700).
interface Shell {
  child: ChildProcessByStdio<Writable, Readable, null>;
  dir: string;
  waiting: Map<number, (status: number) => void>;
}

let fromShell = false;
let shell: Shell | undefined;
let next = 0;

// A start no longer blocks the loop, so nothing else holds back a burst of git: hundreds at once ran CI's runner out of
// processes, and every spec beside it failed to start one (EAGAIN).
const MAX_RUNNING = availableParallelism();
let running = 0;
const queued: (() => void)[] = [];
// A finished command hands its slot straight to the next one waiting.
const slot = async () => {
  if (running < MAX_RUNNING) {
    running += 1;
    return;
  }
  await new Promise<void>(resolve => {
    queued.push(resolve);
  });
};
const release = () => {
  const waiting = queued.shift();
  if (waiting === undefined) {
    running -= 1;
  } else {
    waiting();
  }
};

const QUOTED_QUOTE = "'\\''";
const quote = (word: string) => `'${word.replaceAll("'", QUOTED_QUOTE)}'`;

const openShell = (): Shell => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-starts-'));
  const child = spawn('sh', [], { stdio: ['pipe', 'pipe', 'ignore'] });
  const opened: Shell = { child, dir, waiting: new Map() };
  createInterface({ input: child.stdout }).on('line', line => {
    const [id = -1, status = -1] = line.split(' ').map(Number);
    opened.waiting.get(id)?.(status);
    opened.waiting.delete(id);
    idle(opened);
  });
  const closed = () => {
    if (shell === opened) {
      shell = undefined;
    }
    for (const done of opened.waiting.values()) {
      done(-1);
    }
    opened.waiting.clear();
    rmSync(dir, { recursive: true, force: true });
  };
  child.on('close', closed);
  child.on('error', closed);
  child.stdin.on('error', () => undefined);
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
  idle(opened);
  return opened;
};

// The shell keeps the loop alive only while a command it started runs.
const idle = ({ child, waiting }: Shell) => {
  const handles = [child, child.stdin, child.stdout] as { ref: () => void; unref: () => void }[];
  for (const handle of handles) {
    if (waiting.size === 0) {
      handle.unref();
    } else {
      handle.ref();
    }
  }
};

// The loop calls this as it starts, while it is still small, so the one start of the shell is cheap.
export const runFilesFromShell = () => {
  fromShell = true;
  shell ??= openShell();
};

const failed = (cmd: string, status: number | string, stdout: unknown, stderr: string): Failure =>
  Object.assign(new Error(`Command failed: ${cmd}\n${stderr}`), { code: status, stdout, stderr, cmd, killed: false, signal: null });

const direct = (file: string, args: string[], { cwd, env, input }: Options) =>
  new Promise<Output<Buffer>>((resolve, reject) => {
    const child = execFile(file, args, { cwd, env, encoding: 'buffer', maxBuffer: Number.POSITIVE_INFINITY }, (error, stdout, stderr) => {
      if (error) {
        reject(Object.assign(error, { stdout, stderr: stderr.toString('utf8') }));
        return;
      }
      resolve({ stdout, stderr: stderr.toString('utf8') });
    });
    if (input !== undefined) {
      child.stdin?.end(input);
    }
  });

// Only git waits for a slot: an agent's setup or a build through sh can run for minutes, and must not hold git back.
const throughShell = async (file: string, args: string[], options: Options): Promise<Output<Buffer>> => {
  if (file !== 'git') {
    return inShell(file, args, options);
  }
  await slot();
  try {
    return await inShell(file, args, options);
  } finally {
    release();
  }
};

const inShell = async (file: string, args: string[], { cwd, env = process.env, input }: Options): Promise<Output<Buffer>> => {
  shell ??= openShell();
  const opened = shell;
  next += 1;
  const id = next;
  const base = path.join(opened.dir, String(id));
  const files = { in: `${base}.in`, out: `${base}.out`, err: `${base}.err` };
  if (input !== undefined) {
    await writeFile(files.in, input);
  }
  const vars = Object.entries(env).flatMap(([name, value]) => (value === undefined ? [] : [quote(`${name}=${value}`)]));
  const command = ['exec', 'env', '-i', ...vars, quote(file), ...args.map(quote)].join(' ');
  const cd = cwd === undefined ? '' : `cd ${quote(cwd)} && `;
  const stdin = input === undefined ? '/dev/null' : quote(files.in);
  const status = await new Promise<number>(resolve => {
    opened.waiting.set(id, resolve);
    idle(opened);
    // A non-interactive dash never reaps its background jobs, and their zombies ran CI's runner out of processes. Started
    // from a subshell the shell waits for, each job is orphaned and init reaps it.
    opened.child.stdin.write(`( { (${cd}${command}) <${stdin} >${quote(files.out)} 2>${quote(files.err)}; printf '%s %s\\n' ${id} $?; } & )\n`);
  });
  const [stdout, stderr] = await Promise.all([readFile(files.out).catch(() => Buffer.alloc(0)), readFile(files.err, 'utf8').catch(() => '')]);
  await Promise.all(Object.values(files).map(each => rm(each, { force: true })));
  const cmd = [file, ...args].join(' ');
  if (status === -1) {
    throw failed(cmd, 'ESHELL', stdout, 'the shell that starts processes exited');
  }
  if (status !== 0) {
    throw failed(cmd, status, stdout, stderr);
  }
  return { stdout, stderr };
};

// execFile's promise, from the loop's shell once the loop has called runFilesFromShell, or directly in a command.
// No maxBuffer: output goes through a file, and every caller that set one only raised it.
export function runFile(file: string, args: string[], options: Options & { encoding: 'buffer' }): Promise<Output<Buffer>>;
export function runFile(file: string, args: string[], options?: Options & { encoding?: 'utf8' }): Promise<Output<string>>;
export async function runFile(file: string, args: string[], options: Options & { encoding?: 'buffer' | 'utf8' } = {}) {
  const { stdout, stderr } = await (fromShell ? throughShell : direct)(file, args, options).catch((error: Failure) => {
    if (options.encoding !== 'buffer' && Buffer.isBuffer(error.stdout)) {
      error.stdout = error.stdout.toString('utf8');
    }
    throw error;
  });
  return { stdout: options.encoding === 'buffer' ? stdout : stdout.toString('utf8'), stderr };
}
