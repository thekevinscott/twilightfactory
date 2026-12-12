/** Only one tf loop runs per repository (#1635). */
import { execFile, spawn } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, onTestFinished, test } from 'vitest';

const inode = (folder: string) => {
  const [socket] = readdirSync(folder).filter(name => name.endsWith('.sock'));
  return socket === undefined ? undefined : statSync(path.join(folder, socket), { throwIfNoEntry: false })?.ino;
};

/** A second `tf run` unlinked the live loop's socket, and `tf status` stopped answering (#1635). The second loop may give up or take the socket, but `tf status` must still answer after. */
test.skip('A second tf run for the same repository leaves the running loop answering tf status', async () => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('chat-context/repo', log), GH_TOKEN: 'gho_second_loop' });
  const folder = path.join(env.XDG_RUNTIME_DIR ?? '', 'twilightfactory');
  const first = inode(folder);
  const second = spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env, stdio: 'ignore' });
  onTestFinished(() => {
    second.kill('SIGKILL');
  });
  // It gave up on its own, or it took the socket.
  await expect.poll(() => second.exitCode !== null || inode(folder) !== first, { timeout: 15_000 }).toBe(true);
  second.kill('SIGKILL');
  const status = () =>
    promisify(execFile)(cli[0], [...cli.slice(1), 'status'], { cwd, env, encoding: 'utf8' }).then(
      ({ stdout }) => stdout,
      (error: Error) => error.message,
    );
  await expect.poll(status, { timeout: 10_000 }).toMatch(/^State: \S+/m);
}, 45_000);
