import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

// #1139: the Claude Code mod runs `tf state` in a new process on each change, so it has no ETags to make a read free.
// Three open pull requests (#92, #94, #96) must not cost a REST read each for their conflicts.
test('tf state reads no open pull request one by one', async () => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('state/fix-ci', log), GH_TOKEN: 'gho_state_reads' });
  await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env, encoding: 'utf8' });
  const single = requestLog(log).filter(({ url }) => /\/pulls\/\d+$/.test(new URL(url).pathname));
  expect(single.map(({ url }) => url)).toEqual([]);
});
