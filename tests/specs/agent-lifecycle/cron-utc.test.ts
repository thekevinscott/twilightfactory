/**
 * A scheduled agent's cron fires in UTC, whatever the machine's time zone, so `0 3 * * *` means 03:00 UTC on every box tf runs
 * on (#2378).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

/**
 * The loop runs fourteen hours ahead of UTC. `tf agents --json` still lists the next fire, and the last one its countdown
 * clock runs from (#2952), at 03:00 UTC, not 03:00 local.
 */
test.skip("A scheduled agent's next fire is read in UTC, not the machine's time zone", async () => {
  const cwd = gitRepo();
  mkdirSync(path.join(cwd, 'agents', 'nightly'), { recursive: true });
  writeFileSync(path.join(cwd, 'agents', 'nightly', 'agent.json'), JSON.stringify({ name: 'nightly', cron: '0 3 * * *' }));
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files'), GH_TOKEN: 'gho_cron_utc', TZ: 'Pacific/Kiritimati' });
  const agents = JSON.parse(execFileSync(cli[0], [...cli.slice(1), 'agents', '--json'], { cwd, env, encoding: 'utf8' }));
  expect(agents).toEqual([
    { name: 'nightly', cron: '0 3 * * *', next: expect.stringMatching(/T03:00:00\.000Z$/), last: expect.stringMatching(/T03:00:00\.000Z$/), active: true },
  ]);
}, 60_000);
