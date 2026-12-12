/**
 * `tf run` coalesces bursts of GitHub changes. Each `changed:` line makes the Claude Code mod read all of GitHub again in a new process, with no ETags (#1139).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { afterEach, expect, test } from 'vitest';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const WATCH_MS = 100;
// tf folds `changed:` lines over twelve watches (#1139).
const FOLD_WATCHES = 12;

// The poll of the open issue list, which tf sends once a watch.
const isOpenList = ({ url }: { url: string }) => {
  const { pathname, searchParams } = new URL(url);
  return pathname.endsWith('/issues') && searchParams.get('state') === 'open' && !searchParams.has('sort') && !searchParams.has('labels');
};

/** Ten changes, each a watch apart, as when issues are filed and labeled at once, must cost at most two rereads, not one per change (#1139). */
test.skip('tf run folds a burst of open issue list changes into a few changed: issues lines', async () => {
  const { log } = await proxyRequests();
  const env = { ...process.env, ...proxyEnv('pr-pane/fading', log), GH_TOKEN: 'gho_run_burst', TF_WATCH_MS: String(WATCH_MS), XDG_RUNTIME_DIR: runtimeDir() };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd: gitRepo(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  const changes = () => output.match(/^changed: issues$/gm)?.length ?? 0;
  const listReads = () => requestLog(log).filter(isOpenList).length;
  // Counts polls of the open issue list, a watch apart. A few reads are tf's own on a change rather than polls.
  const polled = (watches: number) => listReads() + watches + 8;
  await expect.poll(changes, { timeout: 15_000 }).toBeGreaterThan(0);
  // Past the fold startup opened, so the burst starts one of its own.
  const settled = polled(FOLD_WATCHES);
  await expect.poll(listReads, { timeout: 15_000 }).toBeGreaterThanOrEqual(settled);
  const before = changes();
  // Each change waits for the loop's next read of the list, a watch, so the burst ends inside one fold.
  for (let flip = 0; flip < 10; flip += 1) {
    proxyEnv(flip % 2 === 0 ? 'pr-pane/fading-merged' : 'pr-pane/fading', log);
    const read = listReads();
    await expect.poll(listReads, { timeout: 15_000 }).toBeGreaterThan(read);
  }
  // Until the fold's closing line, or past the fold when there is none, then a few polls for a line after it.
  const folded = polled(FOLD_WATCHES);
  await expect.poll(() => changes() - before >= 2 || listReads() >= folded, { timeout: 15_000 }).toBe(true);
  const stragglers = polled(2);
  await expect.poll(listReads, { timeout: 15_000 }).toBeGreaterThanOrEqual(stragglers);
  expect(changes() - before).toBeLessThanOrEqual(2);
}, 30_000);
