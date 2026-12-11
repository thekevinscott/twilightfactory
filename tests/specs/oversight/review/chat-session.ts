import { spawn } from 'node:child_process';
import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { onTestFinished } from 'vitest';
import { stubBin } from '../../../claude-code.ts';

// The review chat is the Claude Code session that runs tf's mod (#2172). This stands in for that session without
// Claude Code: the spec's own process is the active session, the spec writes its transcript, and the mod's relay,
// `tf session-chat`, prints what the page sends into it.

// The loop's env: stub systemd lists this process's session unit, so the loop takes it for the active session.
export const sessionEnv = () => {
  const log = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  writeFileSync(log, `--user\n--unit=tf-session-thekevinscott-twilightfactory-${process.pid}\n\n`);
  return { TF_SYSTEMD_LOG: log, PATH: `${stubBin()}:${process.env.PATH}` };
};

type Role = 'user' | 'assistant';

const entry = (role: Role, text: string) =>
  role === 'user'
    ? { type: 'user', origin: { kind: 'human' }, message: { role, content: text } }
    : { type: 'assistant', message: { role, content: [{ type: 'text', text }] } };

// Starts the relay in `cwd` once the loop runs there. The transcript opens with `lines`, raw transcript text, then
// `turns`. `say` adds a turn to the transcript; `sent` is every message the page sent, in order; `transcript` is its path.
export const chatSession = (cwd: string, env: Record<string, string | undefined>, turns: { role: Role; text: string }[] = [], lines = '') => {
  const transcript = path.join(mkdtempSync(path.join(tmpdir(), 'tf-session-')), 'session.jsonl');
  writeFileSync(transcript, lines);
  const say = (role: Role, text: string) => appendFileSync(transcript, `${JSON.stringify(entry(role, text))}\n`);
  for (const { role, text } of turns) {
    say(role, text);
  }
  const relay = spawn(cli[0], [...cli.slice(1), 'session-chat', '--session', String(process.pid), '--transcript', transcript], {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  onTestFinished(() => {
    relay.kill('SIGKILL');
  });
  let out = '';
  relay.stdout.on('data', chunk => {
    out += String(chunk);
  });
  const sent = () =>
    out
      .split('\n')
      .filter(Boolean)
      .map(line => (JSON.parse(line) as { text: string }).text);
  return { say, sent, transcript };
};
