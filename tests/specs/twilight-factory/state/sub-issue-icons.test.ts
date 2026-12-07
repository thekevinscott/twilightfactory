import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

// The pr-pane/epics fixture: epic #120 with sub-issues #121 and #122 (open) and #123 (closed).
test('It gives sub-issue rows the same icon and status as top-level rows', async () => {
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('pr-pane/epics'), GH_TOKEN: 'gho_epics' });
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env, encoding: 'utf8' });
  const epic = JSON.parse(stdout).issues.find(({ number }) => number === 120);
  const rows = Object.fromEntries(epic.subIssues.map(({ number, icon, status }) => [number, { icon, status }]));
  expect(rows).toMatchObject({
    121: { icon: '● ', status: 'UNCLAIMED' },
    122: { icon: '● ', status: 'UNCLAIMED' },
    123: { icon: '✅', status: 'MERGED' },
  });
});
