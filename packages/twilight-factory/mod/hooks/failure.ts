import type { EngineInterface } from 'claude-code';

import { run } from './home';
import type { Failure } from '../types';

// The pane and the toasts draw only a failure's fixed label (#835). What the process or the exception said goes to
// the debug log, and its one telling line to the pane's error rows alone (#839).

export const FAILED: Record<Failure, string> = {
  crashed: 'crashed',
  'timed-out': 'timed out',
  refused: 'read-only: another session is active',
  denied: 'denied',
  'no-agent-type': 'no tf-worker agent type',
  unregistered: "couldn't register tf-worker",
  'hook-refused': 'a hook or permission rule refused it',
};

// A floating toast wraps past about 30 cells, so a refusal's label goes on the bar, one line (#1285).
export const REFUSED_TOAST = { place: 'bar' } as const;

type Logs = Pick<EngineInterface, 'ui'>;
type Runs = Pick<EngineInterface, 'ui' | 'process' | 'fs'>;
interface Init {
  cwd?: string;
  timeoutMs?: number;
}

function logged($: Logs, kind: Failure, detail: string) {
  $.ui.log(`tf: ${kind}: ${detail}`, { to: 'debug' });
  return kind;
}

// tf's loop refuses a write from a session that isn't the active one with `tf: read-only: …` (main.ts).
export function exited($: Logs, argv: readonly string[], { exitCode, stderr }: { exitCode: number; stderr: string }): Failure {
  return logged($, /^tf: read-only:/m.test(stderr) ? 'refused' : 'crashed', `${argv.join(' ')} exited ${exitCode}\n${stderr}`);
}

// $.process.run rejects when the command can't start or is still running at its timeout.
export function thrown($: Logs, argv: readonly string[], error: unknown): Failure {
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
  return logged($, /still running after/.test(detail) ? 'timed-out' : 'crashed', `${argv.join(' ')}: ${detail}`);
}

export function denied($: Logs, what: string, deny: string): Failure {
  return logged($, 'denied', `${what}: ${deny}`);
}

// Claude Code names a missing agent type in its own words, which changed by v2.1.337 (#1329); any other refusal of a
// spawn carries a hook's or a rule's reason, which the pane never draws (#1285).
const NO_AGENT_TYPE = /names no agent this call can dispatch|Agent type '[^']*' not found/;

export function spawnDenied($: Logs, what: string, deny: string): Failure {
  return logged($, NO_AGENT_TYPE.test(deny) ? 'no-agent-type' : 'hook-refused', `${what}: ${deny}`);
}

const oneLine = (text: string) => text.replace(/\p{Cc}+/gu, ' ').trim();

// Node's error line, else stderr's last line before Node's version.
export const stderrLine = (stderr: string, exitCode: number) => {
  const output = stderr.trim().split('\n');
  const line = output.find(text => /^\w*Error\b/.test(text)) ?? output.findLast(text => text && !/^Node\.js v/.test(text));
  return oneLine(line?.replace(/^tf: /, '') || `exit ${exitCode}`);
};

const message = (error: unknown) => oneLine((error instanceof Error ? error.message : String(error)).split('\n')[0] ?? '');

// A command's stdout parsed as JSON, or why it gave none.
export async function runJson<T>($: Runs, argv: readonly string[], init?: Init): Promise<{ value?: T; failure?: Failure; detail?: string }> {
  try {
    const ran = await run($, argv, init);
    if (ran.exitCode !== 0) {
      return { failure: exited($, argv, ran), detail: stderrLine(ran.stderr, ran.exitCode) };
    }
    return { value: JSON.parse(ran.stdout) as T };
  } catch (error) {
    return { failure: thrown($, argv, error), detail: message(error) };
  }
}

// Runs a command for its exit alone: undefined once it exits with one of `allowed`, else why not.
export async function runOk($: Runs, argv: readonly string[], init?: Init, allowed: number[] = [0]) {
  try {
    const ran = await run($, argv, init);
    return allowed.includes(ran.exitCode) ? undefined : exited($, argv, ran);
  } catch (error) {
    return thrown($, argv, error);
  }
}
