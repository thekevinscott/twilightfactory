import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { launch } from 'test-proxy';

const dist = (file: string) => fileURLToPath(new URL(`../../../packages/twilight-factory/${file}`, import.meta.url));

const variants: Record<string, { file: string; env?: Record<string, string> }> = {
  base: { file: 'dist/main.js', env: { TF_NO_EARLY_GIT: '1' } },
  earlyGit: { file: 'dist/main.js' },
  cache: { file: 'dist/cli.js' },
  piBundle: { file: 'distpb/cli.js' },
  oneFile: { file: 'dist/cli-bundle.js'},
};

test('A/B time to first status', { timeout: 300_000 }, async ({ terminal }) => {
  const timeToStatus = async (name: string) => {
    const { file, env = {} } = variants[name];
    const session = proxySession('pr-pane/green-recent');
    const started = Date.now();
    const term = launch(terminal, ['node', dist(file)], session, { env: { GH_TOKEN: 'gho_pane', ...env }, cols: 120 });
    let first = 0;
    let elapsed = 0;
    // biome-ignore lint/nursery/noDanglingUnderscore: measurement only, needs raw PTY timing.
    term._child.onData((data: string) => {
      first ||= Date.now() - started;
      if (!elapsed && data.includes('waiting')) { elapsed = Date.now() - started; }
    });
    await waitForStatus(term, /⚪\s+waiting/);
    await term.kill();
    return [first, elapsed];
  };
  const names = Object.keys(variants);
  for (const name of names) { await timeToStatus(name); }
  const times = Object.fromEntries(names.map((n) => [n, [] as number[][]]));
  for (let round = 0; round < 9; round += 1) {
    for (const name of names) { times[name].push(await timeToStatus(name)); }
  }
  const median = (xs: number[]) => xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)];
  for (const name of names) {
    const status = times[name].map(([, s]) => s);
    const first = times[name].map(([f]) => f);
    process.stderr.write(`AB ${name.padEnd(9)} status median ${median(status)} first-output median ${median(first)} | ${status.join(' ')}\n`);
  }
});
