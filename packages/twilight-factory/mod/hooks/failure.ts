import type { EngineInterface } from 'claude-code'

import type { Failure } from '../types'

// The pane and the toasts draw only a failure's fixed label (#835). What the process or the exception said goes to
// the debug log alone, where it can't break a row.

export const FAILED: Record<Failure, string> = {
  crashed: 'crashed',
  'timed-out': 'timed out',
  refused: 'read-only: another session is active',
  denied: 'denied',
}

type Logs = Pick<EngineInterface, 'ui'>
type Runs = Pick<EngineInterface, 'ui' | 'process'>
interface Init {
  cwd?: string
  timeoutMs?: number
}

function logged($: Logs, kind: Failure, detail: string) {
  $.ui.log(`tf: ${kind}: ${detail}`, { to: 'debug' })
  return kind
}

// tf's loop refuses a write from a session that isn't the active one with `tf: read-only: …` (main.ts).
export function exited($: Logs, argv: readonly string[], { exitCode, stderr }: { exitCode: number; stderr: string }): Failure {
  return logged($, /^tf: read-only:/m.test(stderr) ? 'refused' : 'crashed', `${argv.join(' ')} exited ${exitCode}\n${stderr}`)
}

// $.process.run rejects when the command can't start or is still running at its timeout.
export function thrown($: Logs, argv: readonly string[], error: unknown): Failure {
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error)
  return logged($, /still running after/.test(detail) ? 'timed-out' : 'crashed', `${argv.join(' ')}: ${detail}`)
}

export function denied($: Logs, what: string, deny: string): Failure {
  return logged($, 'denied', `${what}: ${deny}`)
}

// A command's stdout parsed as JSON, or why it gave none.
export async function runJson<T>($: Runs, argv: readonly string[], init?: Init): Promise<{ value?: T; failure?: Failure }> {
  try {
    const ran = await $.process.run(argv, init)
    if (ran.exitCode !== 0) { return { failure: exited($, argv, ran) } }
    return { value: JSON.parse(ran.stdout) as T }
  } catch (error) {
    return { failure: thrown($, argv, error) }
  }
}

// Runs a command for its exit alone: undefined once it exits with one of `allowed`, else why not.
export async function runOk($: Runs, argv: readonly string[], init?: Init, allowed: number[] = [0]) {
  try {
    const ran = await $.process.run(argv, init)
    return allowed.includes(ran.exitCode) ? undefined : exited($, argv, ran)
  } catch (error) {
    return thrown($, argv, error)
  }
}
