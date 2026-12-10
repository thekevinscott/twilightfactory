/** A spec's own tf loop hands its socket to the loop that replaces it, with nothing in tf turned off for specs (#2298, #2301). */
import { readdirSync, readFileSync, readlinkSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, test } from 'vitest';

const sockets = (folder: string) => readdirSync(folder).filter(name => name.endsWith('.sock'));

const read = (file: string) => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

const cwdOf = (pid: string) => {
  try {
    return readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    return '';
  }
};

// The live `tf run` processes in a repo. Each new loop gets a runtime folder of its own (#2415), so this goes by the repo.
const loopsIn = (repo: string) =>
  readdirSync('/proc')
    .filter(pid => /^\d+$/.test(pid))
    .filter(pid => read(`/proc/${pid}/cmdline`).split('\0').includes('run'))
    .filter(pid => cwdOf(pid) === realpathSync(repo));

/** How a spec's loop and its restart treat the loop's socket. */
describe("A spec's loop socket", () => {
  /**
   * A spec that changes GitHub starts a new loop. If the old one still ran, it could take the socket back from the new
   * one (#1635), and the new loop saw it answer and exited (#2298). Now the old loop leaves the socket to the new one,
   * and once it has answered the reads it already took, it exits (#2301).
   */
  test('A restart leaves only the new loop running', async () => {
    const { log } = await proxyRequests();
    const cwd = gitRepo();
    startLoop(cwd, { ...process.env, ...proxyEnv('chat-context/repo', log), GH_TOKEN: 'gho_spec_loop' });
    await githubChanged(log);
    expect(loopsIn(cwd)).toHaveLength(1);
  }, 30_000);

  /**
   * A running loop takes back a socket file nobody answers on within 5s (#1635). Specs' loops used to skip that check
   * through a test-only setting (#2298); with the restart fixed, they run it like any other loop (#2301).
   */
  test('A loop takes back a socket the spec removed', async () => {
    const { log } = await proxyRequests();
    const cwd = gitRepo();
    const env = startLoop(cwd, { ...process.env, ...proxyEnv('chat-context/repo', log), GH_TOKEN: 'gho_spec_loop' });
    const folder = path.join(env.XDG_RUNTIME_DIR ?? '', 'twilightfactory');
    for (const socket of sockets(folder)) {
      rmSync(path.join(folder, socket));
    }
    await sleep(7000);
    expect(sockets(folder)).toHaveLength(1);
  }, 30_000);
});
