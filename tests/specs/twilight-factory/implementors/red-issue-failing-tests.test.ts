import { expect, test } from 'vitest';
import { systemImplementor } from '../../../../packages/twilight-factory/src/implementors/system.ts';
import { fakeGitHub, repo } from './fakes.ts';

// #986: the fixer can't read GitHub, so the red issue names each failing test and its assertion.

const run = {
  id: 7,
  status: 'completed',
  conclusion: 'failure',
  createdAt: '2026-12-03T12:00:00Z',
  headSha: 'abcdef0123',
  displayTitle: 'Tests (plain)',
  url: 'https://github.com/owner/name/actions/runs/7',
};

const stamp = (line: string) => `2026-12-03T12:01:00.0000000Z ${line}`;

const failedTest = (index: number) => [
  ` FAIL  tests/specs/claude-code/spec-${index}.test.ts > case ${index} fails`,
  `Error: assertion ${index} did not hold`,
  ` ❯ tests/specs/claude-code/spec-${index}.test.ts:28:3`,
  '',
];

const log = [
  '##[group]Run tests/docker/run.sh replay --shard=1/8',
  ' ✓ tests/specs/claude-code/passing.test.ts (1 test) 2000ms',
  '\u001b[31m FAIL \u001b[39m tests/specs/claude-code/tf-mod-left-right.test.ts > Left then right on a plain issue row keeps the pane open with the ring on it',
  'Error: Matcher did not succeed in time',
  ' ❯ tests/specs/claude-code/tf-mod-left-right.test.ts:28:3',
  '',
  ...Array.from({ length: 12 }, (_, index) => failedTest(index + 1)).flat(),
  '##[error]Process completed with exit code 1.',
]
  .map(stamp)
  .join('\n');

const github = fakeGitHub(({ url }) => {
  if (url.includes('/actions/runs/7/jobs')) {
    return {
      jobs: [
        {
          id: 70,
          name: 'tests (1/8)',
          conclusion: 'failure',
          steps: [
            { name: 'Run tests/docker/run.sh replay --shard=1/8', conclusion: 'failure' },
            { name: 'Upload', conclusion: 'success' },
          ],
        },
      ],
    };
  }
  if (url.includes('/jobs/70/logs')) {
    return log;
  }
  if (url.includes('/check-runs/70/annotations')) {
    return [{ message: 'Process completed with exit code 1.' }];
  }
  if (url.endsWith('/issues')) {
    return { number: 9, html_url: 'https://github.com/owner/name/issues/9' };
  }
  return [];
});

test('FILE_ISSUE names each failing test, its assertion and its line, up to ten per job', async () => {
  await systemImplementor({ github: github.github, dispatcher: github.github, repo, head: 'abcdef0123', lastRun: run }).FILE_ISSUE();
  const filed = github.requests.find(({ method, url }) => method === 'POST' && url.endsWith('/issues'));
  const body = String(filed?.body?.body);
  expect(body).toContain('tests/specs/claude-code/tf-mod-left-right.test.ts > Left then right on a plain issue row keeps the pane open with the ring on it');
  expect(body).toContain('Matcher did not succeed in time');
  expect(body).toContain('tests/specs/claude-code/tf-mod-left-right.test.ts:28:3');
  expect(body).toContain('spec-9.test.ts > case 9 fails');
  expect(body).toContain('assertion 9 did not hold');
  expect(body).not.toContain('case 10 fails');
  expect(body).not.toContain('passing.test.ts');
});
