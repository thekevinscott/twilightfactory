/** The main machine keeps one long-lived GitHub client across ticks (#1390). */
import { type ChildProcess, spawn } from 'node:child_process';
import { afterEach, expect, test } from 'vitest';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const HOUR_MS = String(60 * 60 * 1000);
const TICK_MS = 50;
const TICKS = 15;

/** The main machine kept no client between ticks, so every tick listed main's runs again (#1390). One client watches them at the watch interval, and each tick reads what it last heard. A loop that never draws main prints its stderr and requests on failure (#1897). */
test.skip("tf run's main machine lists main's runs once across many ticks", async () => {
  const { log } = await proxyRequests();
  const env = {
    ...process.env,
    ...proxyEnv('pr-pane/recent', log),
    GH_TOKEN: 'gho_main_one_gh',
    TF_REFRESH_MS: String(TICK_MS),
    TF_WATCH_MS: HOUR_MS,
    TF_POLL_MS: HOUR_MS,
    XDG_RUNTIME_DIR: runtimeDir(),
  };
  const child = spawn(cli[0], [...cli.slice(1), 'run', '--ticks'], { cwd: gitRepo(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  let errors = '';
  child.stderr.on('data', (chunk: Buffer) => {
    errors += chunk.toString();
  });
  // A loop that never draws main says why on stderr, and its requests show how far it got (#1897).
  await expect
    .poll(() => output, { timeout: 15_000 })
    .toMatch(/^main: /m)
    .catch((error: unknown) => {
      const requests = requestLog(log).map(({ url }) => url);
      throw new Error(`${String(error)}\nstderr:\n${errors}\nrequests:\n${requests.join('\n')}`);
    });
  const mainTicks = () => output.match(/^tick: main \d+$/gm)?.length ?? 0;
  const drawn = mainTicks();
  await expect.poll(mainTicks, { timeout: 15_000 }).toBeGreaterThanOrEqual(drawn + TICKS);
  const listings = requestLog(log).filter(({ url }) => {
    const parsed = new URL(url);
    return parsed.pathname.endsWith('/actions/workflows/tests.yml/runs') && parsed.searchParams.get('branch') === 'main';
  });
  expect(listings).toHaveLength(1);
}, 30_000);
