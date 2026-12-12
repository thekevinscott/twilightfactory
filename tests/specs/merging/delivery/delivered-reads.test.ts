/**
 * How many GitHub reads an issue whose pull request is already open costs tf on each tick (#2956). Every issue waiting
 * on a train sits in that state, and GitHub's lists of pull requests change on any push to the repo, so a read per
 * issue per tick spent the token's shared rate limit. Driven through `tf run` on issue 12 and its open pull request #40,
 * against a bare origin and fixture GitHub (#2370).
 */
import { expect, test } from 'vitest';
import { BRANCH, change, delivery, git, ISSUE_STATE, issueEntry, poll, remoteHead, runLoop, worktree, writeState } from './delivery-loop.ts';

interface Sent {
  method: string;
  url: string;
}

const branchReads = (sent: Sent[]) => sent.filter(({ method, url }) => method === 'GET' && new URL(url).searchParams.has('head'));

/**
 * The open pull request list, which tf reads on every tick anyway and which shares one ETag across its readers, already
 * shows the issue's pull request. So tf learns the issue delivered from it, with no read of the branch's own list.
 */
test.skip("An issue whose pull request is open costs no read of its branch's pull requests on a tick", async () => {
  const { origin, checkout, fixture, openPulls, branchPulls } = delivery({ issue: issueEntry() });
  const dir = worktree(checkout);
  const head = change(dir, 'a.txt', 'a\n', 'Fix the thing');
  git(dir, 'push', '-q', 'origin', `HEAD:refs/heads/${BRANCH}`);
  openPulls([{ number: 40, ref: BRANCH, sha: head }]);
  branchPulls([{ sha: head }]);
  writeState(dir, ISSUE_STATE, { state: 'complete', tries: 1 });
  const loop = await runLoop(checkout, fixture.dir);
  // The issues tick every refresh and print no line of their own. The agents machine ticks on the same refresh and does,
  // so five of its ticks span at least four of the issues'.
  const agentTicks = () => loop.output().match(/^tick: agents \d+$/gm)?.length ?? 0;
  const from = agentTicks();
  await expect.poll(agentTicks, poll).toBeGreaterThanOrEqual(from + 5);
  expect(remoteHead(origin, BRANCH)).toBe(head);
  expect(branchReads(loop.sent() as Sent[])).toEqual([]);
}, 90_000);
