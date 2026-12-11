import type { EngineInterface } from 'claude-code';

import { cliPath } from './format';
import { spawn } from './home';
import { eachLine } from './notices';
import { claudePid } from './session';
import { parse } from './state-file';

let relay: ReturnType<typeof spawn> | undefined;

// The review site's chat is this session (#2172). The relay names the session and its transcript to tf's loop, and
// prints each message Kevin sends from the page, which goes in as his own prompt. A new session, as /clear makes,
// writes a new transcript, so it starts the relay again.
export async function relayChat($: EngineInterface) {
  await relay?.throw(new Error('a new session')).catch(() => undefined);
  const { transcriptPath } = await $.session.info();
  const argv = ['node', cliPath($.plugin.root), 'session-chat', '--session', await claudePid($), '--transcript', transcriptPath];
  const own = spawn($, { argv });
  relay = own;
  await eachLine(own, line => {
    const text = parse<{ text?: unknown }>(line)?.text;
    if (typeof text === 'string' && text.trim() !== '') {
      void $.prompt.submit({ text, asUser: true }).catch(() => undefined);
    }
  });
}

// Only a session that relays already, so a background one never starts to.
export async function relayAgain($: EngineInterface) {
  if (relay) {
    await relayChat($);
  }
}
