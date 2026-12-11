import { request } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { socketPath } from './active-session.js';
import { githubRepo } from './github-repo.js';

const RETRY_MS = 1000;

// One open request to the loop until it ends, calling `onLine` with each message line it answers.
const once = (socket: string, pathname: string, onLine: (line: string) => void) =>
  new Promise<void>(resolve => {
    const req = request({ socketPath: socket, method: 'GET', path: pathname }, res => {
      let partial = '';
      res.on('data', (chunk: Buffer) => {
        const lines = (partial + chunk.toString()).split('\n');
        partial = lines.pop() ?? '';
        for (const line of lines) {
          if (line !== '') {
            onLine(line);
          }
        }
      });
      res.on('end', resolve);
      res.on('error', () => resolve());
    });
    req.on('error', () => resolve());
    req.end();
  });

// The mod's side of the review site's chat (#2172): holds a request open to tf's loop, naming this session and its
// transcript, for as long as the mod runs it. The loop restarts on new code, so a closed request opens again.
export const relayChat = async (cwd: string, session: string, transcript: string, onLine: (line: string) => void) => {
  const socket = socketPath(await githubRepo(cwd));
  const pathname = `/chat/session?${new URLSearchParams({ session, transcript })}`;
  const relay = async (): Promise<never> => {
    await once(socket, pathname, onLine);
    await sleep(RETRY_MS);
    return relay();
  };
  await relay();
};
