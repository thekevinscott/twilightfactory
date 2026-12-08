import { expect, test } from 'vitest';
import * as action from '../../../../packages/twilight-factory/src/implementors/action.ts';
import { checkout, commitChange, git } from './fakes.ts';

// #1729: a green train lands by fast-forwarding main, so GitHub marks each PR in it merged.

const passed = (headSha: string) => ({ status: 'completed', conclusion: 'success', headSha });

const remoteHead = (cwd: string, branch: string) => git(cwd, 'ls-remote', 'origin', `refs/heads/${branch}`).split(/\s/)[0];

const train = () => {
  const { cwd } = checkout();
  git(cwd, 'checkout', '-q', '-b', 'train-1');
  commitChange(cwd, '-m', 'Merge issue-12 into the train');
  git(cwd, 'push', '-q', 'origin', 'train-1');
  git(cwd, 'checkout', '-q', 'main');
  return { cwd, head: remoteHead(cwd, 'train-1') };
};

test("A train whose head passed and is a fast-forward of main is pushed to main", async () => {
  const { cwd, head } = train();
  expect(action.landTrain).toBeTypeOf('function');
  await action.landTrain(cwd, 'train-1', passed(head));
  expect(remoteHead(cwd, 'main')).toBe(head);
});

test("A train whose head's run failed leaves main where it is", async () => {
  const { cwd, head } = train();
  const main = remoteHead(cwd, 'main');
  await action.landTrain(cwd, 'train-1', { ...passed(head), conclusion: 'failure' });
  expect(remoteHead(cwd, 'main')).toBe(main);
});

test("A train that is not a fast-forward of main leaves main where it is", async () => {
  const { cwd, head } = train();
  commitChange(cwd, '-m', 'Landed on main after the train left');
  git(cwd, 'push', '-q', 'origin', 'main');
  const main = remoteHead(cwd, 'main');
  await action.landTrain(cwd, 'train-1', passed(head));
  expect(remoteHead(cwd, 'main')).toBe(main);
});
