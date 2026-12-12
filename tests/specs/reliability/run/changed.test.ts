/**
 * `tf run` says when GitHub moved. The Claude Code mod follows its journal and refreshes on each `changed:` line (#670).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { afterEach, expect, test } from 'vitest';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

// tf folds `changed:` lines over twelve watches (#1139).
const FOLD_WATCHES = 12;

// The poll of the open issue list, which tf sends once a watch.
const isOpenList = ({ url }: { url: string }) => {
  const { pathname, searchParams } = new URL(url);
  return pathname.endsWith('/issues') && searchParams.get('state') === 'open' && !searchParams.has('sort') && !searchParams.has('labels');
};

/** A new open issue list from GitHub prints a new `changed: issues` line, so the pane refreshes without polling of its own (#670). */
test.skip('tf run prints changed: issues each time GitHub answers a different open issue list', async () => {
  const { log } = await proxyRequests();
  const env = { ...process.env, ...proxyEnv('pr-pane/fading', log), GH_TOKEN: 'gho_run', TF_WATCH_MS: '50', XDG_RUNTIME_DIR: runtimeDir() };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd: gitRepo(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  const changes = () => output.match(/^changed: issues$/gm)?.length ?? 0;
  const listReads = () => requestLog(log).filter(isOpenList).length;
  await expect.poll(changes, { timeout: 15_000 }).toBeGreaterThan(0);
  // Past the fold the first line opened, so a late line from startup can't pass for the change's (#1139). A few of
  // these reads are tf's own on a change rather than polls.
  const settled = listReads() + FOLD_WATCHES + 8;
  await expect.poll(listReads, { timeout: 15_000 }).toBeGreaterThanOrEqual(settled);
  const before = changes();
  proxyEnv('pr-pane/fading-merged', log);
  await expect.poll(changes, { timeout: 10_000 }).toBeGreaterThan(before);
}, 30_000);
