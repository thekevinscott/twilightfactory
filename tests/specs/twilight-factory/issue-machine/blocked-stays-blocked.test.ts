/**
 * An issue whose agent named an open blocker waits until that blocker closes, even when GitHub later reports the
 * issue as unblocked while the blocker is still open. Four issues each burned a second agent run that way (#2162).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { issue, setup } from './issue-machine-fakes.ts';

/**
 * The agent writes `#7` to blocked-by.md and tf links it. An event that says nothing blocks the issue, while #7 is
 * still open, starts no agent; #7 closing does.
 */
test('An issue blocked by an open issue its agent named starts no agent until that issue closes', async () => {
  const { source, machines, launched, dir, writes } = setup(({ method, url }) =>
    method === 'GET' && url.endsWith('/issues/7') ? { number: 7, id: 700 } : undefined,
  );
  source.emit('issues.opened', issue(7));
  source.emit('issues.opened', issue(12, ['claim']));
  await machines.tick();
  expect(launched).toEqual(['.state/agent/agent.json']);
  const stateFile = path.join(dir(12), '.state/agent/agent.json');
  writeFileSync(path.join(path.dirname(stateFile), 'blocked-by.md'), '#7\n');
  writeFileSync(stateFile, JSON.stringify({ ...JSON.parse(readFileSync(stateFile, 'utf8')), state: 'complete' }));
  await machines.tick();
  await vi.waitFor(() => expect(writes()).toContain('POST /repos/owner/name/issues/12/dependencies/blocked_by'), { timeout: 5000, interval: 50 });
  source.emit('issues.edited', { ...issue(12, ['claim']), blockedBy: 0 });
  await machines.tick();
  await machines.tick();
  expect(launched).toEqual(['.state/agent/agent.json']);
  source.emit('issues.closed', issue(7, [], 'closed'));
  await machines.tick();
  await machines.tick();
  expect(launched).toEqual(['.state/agent/agent.json', '.state/agent/agent.json']);
  machines.stop();
});
