import { tmpdir } from 'node:os';
import path from 'node:path';
import { githubRepo } from './github-repo.js';
import { Missing } from './missing.js';

// The commands' side of the loop's socket, apart from the server, so a command loads none of it (#3659).
// An ESM import of node:http loads undici for its lazy exports, about 15ms of a command's 40 (#3659).
const { request } = process.getBuiltinModule('node:http');

export const unitName = (repo: string) => repo.replaceAll(/[^A-Za-z0-9]+/g, '-');

export const socketPath = (repo: string) => path.join(process.env.XDG_RUNTIME_DIR || tmpdir(), 'twilightfactory', `${unitName(repo)}.sock`);

export const askLoop = (repo: string, method: 'GET' | 'POST', pathname: string) =>
  new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    const req = request({ socketPath: socketPath(repo), method, path: pathname }, res => {
      let data = '';
      res.on('data', (chunk: Buffer) => {
        data += chunk.toString();
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(data) }));
    });
    req.on('error', reject);
    req.end();
  });

const NO_LOOP = "tf's loop did not answer: start it with `tf run`";
// The loop answers at once from its last read; with none yet it answers once its first read ends or passes its
// deadline (BUILD_MS). So a loop that is up is waited for, never timed out: a busy one is slow, not missing (#1462).
const NO_READ = "tf's loop could not read GitHub";

// The loop's answer to a read. It throws when no loop runs, or when the loop's read failed with nothing to answer with.
export const fromLoop = async (
  cwd: string,
  pathname:
    | `/${'state' | 'status' | 'settings' | 'pane' | 'openings' | 'bug-issues'}`
    | `/agents${string}`
    | `/${'state' | 'pane' | 'issue' | 'issues' | 'prompt' | 'settings' | 'failing' | 'flakes'}?${string}`,
  method: 'GET' | 'POST' = 'GET',
) => {
  const answer = await askLoop(await githubRepo(cwd), method, pathname).catch(() => undefined);
  if (!answer) {
    throw new Error(NO_LOOP);
  }
  if (answer.status === 404 && typeof answer.body.error === 'string') {
    throw new Missing(answer.body.error);
  }
  if (answer.status !== 200) {
    throw new Error(NO_READ);
  }
  return answer.body;
};
