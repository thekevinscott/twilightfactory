import { expect, test } from 'vitest';
import { systemImplementor } from '../../../../packages/twilight-factory/src/implementors/system.ts';
import { fakeGitHub, type Request, repo } from './fakes.ts';

// #779: tf acts on each state of the system machine (packages/state-machines/system/README.md).

const run = {
  id: 7,
  status: 'completed',
  conclusion: 'failure',
  createdAt: '2026-12-03T12:00:00Z',
  headSha: 'abcdef0123',
  displayTitle: 'Tests (plain)',
  url: 'https://github.com/owner/name/actions/runs/7',
};

const failedRun = fakeGitHub(({ url }) => {
  if (url.includes('/actions/runs/7/jobs')) {
    return {
      jobs: [
        { id: 70, name: 'specs (1)', conclusion: 'failure', steps: [{ name: 'Run tests', conclusion: 'failure' }] },
        { id: 71, name: 'specs (2)', conclusion: 'cancelled', steps: [{ name: 'Run tests', conclusion: 'cancelled' }] },
        { id: 72, name: 'lint', conclusion: 'success', steps: [] },
      ],
    };
  }
  if (url.includes('/check-runs/71/annotations')) {
    return [{ message: 'The job has exceeded the maximum execution time of 15m0s' }];
  }
  if (url.includes('/check-runs/')) {
    return [];
  }
  if (url.endsWith('/issues')) {
    return { number: 9, html_url: 'https://github.com/owner/name/issues/9' };
  }
  return [];
});

const implementor = (github = fakeGitHub()) => systemImplementor({ github: github.github, dispatcher: github.github, repo, head: 'abcdef0123', lastRun: run });

test('It has an action for every state of the system machine', () => {
  expect(Object.keys(implementor()).toSorted()).toEqual(['FILE_ISSUE', 'GO', 'STOP']);
});

test('GO dispatches tests.yml on main and marks the head', async () => {
  const github = fakeGitHub(() => []);
  await implementor(github).GO();
  const posts = github.requests.filter(({ method }) => method === 'POST');
  expect(posts.map(({ url }) => new URL(url).pathname)).toEqual([
    '/repos/owner/name/actions/workflows/tests.yml/dispatches',
    '/repos/owner/name/statuses/abcdef0123',
  ]);
  expect(posts[0]?.body).toMatchObject({ ref: 'main' });
});

test('STOP changes nothing when no two red issues name the same run (#1075)', async () => {
  const github = fakeGitHub(() => []);
  await implementor(github).STOP();
  expect(github.requests.filter(({ method }) => method !== 'GET')).toEqual([]);
});

test('FILE_ISSUE files an issue labeled red and claim that names each failed job, its conclusion and its annotations', async () => {
  await implementor(failedRun).FILE_ISSUE();
  const filed = failedRun.requests.find(({ method, url }) => method === 'POST' && url.endsWith('/issues'));
  expect(filed?.body?.labels).toEqual(['red', 'claim']);
  expect(filed?.body?.title).toContain('abcdef0');
  const body = String(filed?.body?.body);
  expect(body).toContain(run.url);
  expect(body).toContain('specs (1)');
  expect(body).toContain('failure');
  expect(body).toContain('specs (2)');
  expect(body).toContain('cancelled');
  expect(body).toContain('The job has exceeded the maximum execution time');
  expect(body).not.toContain('lint');
});

test('FILE_ISSUE files nothing when an open red issue already names the run (#830)', async () => {
  const github = fakeGitHub(({ method, url }) => {
    if (method === 'GET' && new URL(url).pathname === '/repos/owner/name/issues') {
      return [{ number: 827, labels: [{ name: 'red' }], title: 'main is red at abcdef0', body: `tests.yml run 7 on main failed at abcdef0123: ${run.url}` }];
    }
    if (url.includes('/jobs')) {
      return { jobs: [] };
    }
    return [];
  });
  await implementor(github).FILE_ISSUE();
  expect(github.requests.filter(({ method }) => method === 'POST')).toEqual([]);
});

test('FILE_ISSUE still files when the open red issues name other runs (#830)', async () => {
  const github = fakeGitHub(({ method, url }) => {
    if (method === 'GET' && new URL(url).pathname === '/repos/owner/name/issues') {
      return [
        {
          number: 800,
          labels: [{ name: 'red' }],
          title: 'main is red at 1234567',
          body: 'tests.yml run 70 on main failed at 1234567: https://github.com/owner/name/actions/runs/70',
        },
      ];
    }
    if (method === 'POST' && url.endsWith('/issues')) {
      return { number: 9, html_url: 'https://github.com/owner/name/issues/9' };
    }
    if (url.includes('/jobs')) {
      return { jobs: [] };
    }
    return [];
  });
  await implementor(github).FILE_ISSUE();
  expect(github.requests.filter(({ method, url }) => method === 'POST' && url.endsWith('/issues'))).toHaveLength(1);
});

test('FILE_ISSUE files nothing when an open red issue names the run in another format (#890)', async () => {
  const github = fakeGitHub(({ method, url }) => {
    if (method === 'GET' && new URL(url).pathname === '/repos/owner/name/issues') {
      return [{ number: 884, labels: [{ name: 'red' }], title: 'Main is red at abcdef0', body: `Failed run: ${run.url}` }];
    }
    if (url.includes('/jobs')) {
      return { jobs: [] };
    }
    return [];
  });
  await implementor(github).FILE_ISSUE();
  expect(github.requests.filter(({ method }) => method === 'POST')).toEqual([]);
});

test('FILE_ISSUE closes its own issue when another filer opened one for the same run first (#890)', async () => {
  let filed = false;
  const github = fakeGitHub(({ method, url }) => {
    const { pathname } = new URL(url);
    if (method === 'GET' && pathname === '/repos/owner/name/issues') {
      return filed
        ? [
            { number: 9, labels: [{ name: 'red' }], title: 'main is red at abcdef0', body: `tests.yml run 7 on main failed at abcdef0123: ${run.url}` },
            { number: 8, labels: [{ name: 'red' }], title: 'main is red at abcdef0', body: `tests.yml run 7 on main failed at abcdef0123: ${run.url}` },
          ]
        : [];
    }
    if (method === 'POST' && pathname === '/repos/owner/name/issues') {
      filed = true;
      return { number: 9, html_url: 'https://github.com/owner/name/issues/9' };
    }
    if (url.includes('/jobs')) {
      return { jobs: [] };
    }
    return [];
  });
  await implementor(github).FILE_ISSUE();
  const closed = github.requests.find(({ method, url }) => method === 'PATCH' && new URL(url).pathname === '/repos/owner/name/issues/9');
  expect(closed?.body).toMatchObject({ state: 'closed' });
  expect(github.requests.some(({ method, url }) => method === 'PATCH' && new URL(url).pathname === '/repos/owner/name/issues/8')).toBe(false);
});

// GitHub's label-filtered issue list lags an issue created seconds ago; the plain list does not (#1075).
const laggingGitHub = (seeded: { number: number; title: string; body: string }[] = []) => {
  const issues = seeded.map(issue => ({ ...issue, labels: [{ name: 'red' }], state: 'open', fresh: false }));
  const list = (labelled: boolean) => {
    const open = issues.filter(issue => issue.state === 'open');
    return labelled ? open.filter(issue => !issue.fresh) : open;
  };
  const create = (body: Request['body']) => {
    const number = Math.max(1072, ...issues.map(issue => issue.number)) + 1;
    issues.push({ number, title: String(body?.title), body: String(body?.body), labels: [{ name: 'red' }, { name: 'claim' }], state: 'open', fresh: true });
    return { number, html_url: `https://github.com/owner/name/issues/${number}` };
  };
  const patch = (number: number, body: Request['body']) => {
    const issue = issues.find(each => each.number === number);
    if (issue && body?.state) {
      issue.state = String(body.state);
    }
    return issue ?? {};
  };
  const github = fakeGitHub(({ method, url, body }) => {
    const { pathname, searchParams } = new URL(url);
    const numbered = pathname.match(/^\/repos\/owner\/name\/issues\/(?<number>\d+)$/)?.groups?.number;
    if (pathname === '/repos/owner/name/issues') {
      return method === 'GET' ? list(searchParams.has('labels')) : create(body);
    }
    if (method === 'PATCH' && numbered) {
      return patch(Number(numbered), body);
    }
    if (url.includes('/jobs')) {
      return { jobs: [] };
    }
    return [];
  });
  return { ...github, issues };
};

test('Two FILE_ISSUE passes in a row file one issue while the label-filtered list lags (#1075)', async () => {
  const github = laggingGitHub();
  await implementor(github).FILE_ISSUE();
  await implementor(github).FILE_ISSUE();
  expect(github.requests.filter(({ method, url }) => method === 'POST' && new URL(url).pathname === '/repos/owner/name/issues')).toHaveLength(1);
});

test('A STOP pass closes all but the lowest of two open red issues that name the same run (#1075)', async () => {
  const named = { title: 'main is red at abcdef0', body: `tests.yml run 7 on main failed at abcdef0123: ${run.url}` };
  const github = laggingGitHub([
    { number: 1073, ...named },
    { number: 1074, ...named },
  ]);
  await implementor(github).STOP();
  expect(github.issues.find(({ number }) => number === 1074)?.state).toBe('closed');
  expect(github.issues.find(({ number }) => number === 1073)?.state).toBe('open');
});

// #1775: both of GitHub's issue lists can lag an issue created seconds ago. Everything else answers at once.
test('Two FILE_ISSUE passes in a row file one issue while no issue list shows the first yet (#1775)', async () => {
  const statuses: Record<string, unknown>[] = [];
  let number = 1772;
  const github = fakeGitHub(({ method, url, body }) => {
    const { pathname } = new URL(url);
    if (pathname === '/repos/owner/name/issues') {
      if (method === 'GET') {
        return [];
      }
      number += 1;
      return { number, html_url: `https://github.com/owner/name/issues/${number}` };
    }
    if (pathname.endsWith('/statuses') || pathname.includes('/statuses/')) {
      if (method === 'GET') {
        return statuses.toReversed();
      }
      const status = { ...body, created_at: new Date().toISOString() };
      statuses.push(status);
      return status;
    }
    if (url.includes('/jobs')) {
      return { jobs: [] };
    }
    return [];
  });
  await implementor(github).FILE_ISSUE();
  await implementor(github).FILE_ISSUE();
  expect(github.requests.filter(({ method, url }) => method === 'POST' && new URL(url).pathname === '/repos/owner/name/issues')).toHaveLength(1);
});
