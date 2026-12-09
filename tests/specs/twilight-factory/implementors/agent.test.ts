/**
 * tf's actions for each state of the agent machine (packages/state-machines/agent/README.md), mapped in #779. Each spec runs one action on a real git checkout with a fake GitHub.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { type AgentTarget, agentImplementor } from '../../../../packages/twilight-factory/src/implementors/agent.ts';
import { checkout, fakeGitHub, git, type Request, repo } from './fakes.ts';

const STATE_FILE = '.state/agent/agent.json';

const setup = (extra: Partial<AgentTarget> = {}, answer?: (request: Request) => unknown) => {
  const { cwd } = checkout();
  const github = fakeGitHub(answer);
  const launched: string[] = [];
  const delivered: string[] = [];
  const target: AgentTarget = {
    github: github.github,
    repo,
    cwd,
    number: 12,
    branch: 'issue-12',
    from: 'main',
    stateFile: STATE_FILE,
    launch: async worktree => {
      launched.push(worktree);
    },
    deliver: async worktree => {
      delivered.push(worktree);
    },
    keepStateFile: true,
    ...extra,
  };
  const dir = path.join(cwd, '.worktrees', target.branch);
  const stateFile = path.join(dir, target.stateFile);
  const readState = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  return { cwd, dir, stateFile, readState, github, launched, delivered, actions: agentImplementor(target) };
};

const withState = (stateFile: string, state: object) => {
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify(state));
};

const paths = (requests: { method: string; url: string }[]) => requests.map(({ method, url }) => `${method} ${decodeURIComponent(new URL(url).pathname)}`);

/** A state the machine can return with no action behind it would stop tf on that target, so the map must be complete. */
test('It has an action for every state of the agent machine', () => {
  expect(Object.keys(setup().actions).toSorted()).toEqual(['COMMENT', 'CREATE_WORKTREE', 'DELIVER', 'START_AGENT', 'WAIT']);
});

/** The state file lives in the worktree but must not show as a change, or the agent might commit it. */
test('CREATE_WORKTREE checks out the worktree and writes a not-started state file that git ignores', async () => {
  const { dir, readState, actions } = setup();
  await actions.CREATE_WORKTREE();
  expect(git(dir, 'branch', '--show-current')).toBe('issue-12');
  expect(readState()).toEqual({ state: 'not-started', tries: 0 });
  expect(git(dir, 'status', '--porcelain')).toBe('');
});

/** A pull request's agent must start from the PR's branch on origin, so it builds on what is already pushed. */
test("CREATE_WORKTREE starts a new branch from the parent's origin branch", async () => {
  const { cwd, dir, actions } = setup({ branch: 'fix-thing', from: 'fix-thing' });
  git(cwd, 'commit', '-q', '--allow-empty', '-m', 'On the PR');
  git(cwd, 'push', '-q', 'origin', 'HEAD:fix-thing');
  await actions.CREATE_WORKTREE();
  expect(git(dir, 'log', '-1', '--format=%s')).toBe('On the PR');
  expect(git(dir, 'branch', '--show-current')).toBe('fix-thing');
});

/** A worktree left from an earlier run is reused rather than failing the step, so a restart after a crash still sets up. */
test('CREATE_WORKTREE writes the state file into a worktree that already exists', async () => {
  const { cwd, dir, readState, actions } = setup();
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  await actions.CREATE_WORKTREE();
  expect(readState()).toEqual({ state: 'not-started', tries: 0 });
});

/** Leftover comment.md and blocked-by.md would be read as this run's output. The try count grows so restarts can be bounded. No label is removed, since the state file replaced it (#1463). */
test('START_AGENT removes the old comment and blocker, counts the try and launches the agent', async () => {
  const { dir, stateFile, readState, github, launched, actions } = setup();
  await actions.CREATE_WORKTREE();
  withState(stateFile, { state: 'complete', tries: 2, seen: '2026-12-01T00:00:00Z', finished: true });
  writeFileSync(path.join(path.dirname(stateFile), 'comment.md'), 'old');
  writeFileSync(path.join(path.dirname(stateFile), 'blocked-by.md'), '#7');
  await actions.START_AGENT();
  // #1463: no complete label to remove.
  expect(github.requests).toEqual([]);
  expect(existsSync(path.join(path.dirname(stateFile), 'comment.md'))).toBe(false);
  expect(existsSync(path.join(path.dirname(stateFile), 'blocked-by.md'))).toBe(false);
  expect(readState()).toEqual({ state: 'complete', tries: 3, seen: '2026-12-01T00:00:00Z' });
  expect(launched).toEqual([dir]);
});

/** An agent never comments on an issue (#1463). One with nothing to change commits a review file instead, so an issue agent that ends with no commits and no blocker starts again: no issue rests. */
test('COMMENT on an issue posts nothing and starts its agent again', async () => {
  const { stateFile, readState, github, actions } = setup({ restarts: true });
  await actions.CREATE_WORKTREE();
  withState(stateFile, { state: 'complete', tries: 1 });
  writeFileSync(path.join(path.dirname(stateFile), 'comment.md'), 'Nothing to change: #1380 already does it.');
  await actions.COMMENT();
  expect(github.requests).toEqual([]);
  expect(readState()).toEqual({ state: 'not-started', tries: 1 });
});

/** On a pull request, the comment is the agent's answer. tf posts it and marks the run finished in the state file, not with a label. */
test('COMMENT on a target it does not close posts and marks the run finished, with no label', async () => {
  const { stateFile, readState, github, actions } = setup();
  await actions.CREATE_WORKTREE();
  writeFileSync(path.join(path.dirname(stateFile), 'comment.md'), 'Which one did you mean?');
  await actions.COMMENT();
  expect(paths(github.requests)).toEqual(['POST /repos/owner/name/issues/12/comments']);
  expect(readState()).toMatchObject({ finished: true });
});

/** A blocked agent names the issue it waits on (#1463). tf links it as blocking on GitHub, leaves the issue open, and starts the agent again once nothing blocks it. */
test('COMMENT on a blocked agent links the issue it waits on, posts nothing and keeps the issue open', async () => {
  const { stateFile, readState, github, actions } = setup({ restarts: true }, ({ method, url }) =>
    method === 'GET' && url.endsWith('/issues/7') ? { number: 7, id: 700 } : undefined,
  );
  await actions.CREATE_WORKTREE();
  writeFileSync(path.join(path.dirname(stateFile), 'comment.md'), 'Blocked on #7.');
  writeFileSync(path.join(path.dirname(stateFile), 'blocked-by.md'), '#7\n');
  await actions.COMMENT();
  expect(paths(github.requests)).toEqual(['GET /repos/owner/name/issues/7', 'POST /repos/owner/name/issues/12/dependencies/blocked_by']);
  expect(github.requests[1]?.body).toEqual({ issue_id: 700 });
  expect(readState()).toMatchObject({ state: 'not-started' });
  expect(readState().finished).toBeUndefined();
});

/** GitHub refuses a link that already exists (#1571). That link is done, so the agent waits on its blocker instead of failing on the error. */
test('COMMENT on a blocked agent whose link already exists posts nothing and waits on the blocker', async () => {
  const { stateFile, readState, github, actions } = setup({ restarts: true }, ({ method, url }) => {
    if (method === 'GET' && url.endsWith('/issues/7')) {
      return { number: 7, id: 700 };
    }
    if (method === 'POST' && url.endsWith('/dependencies/blocked_by')) {
      return Response.json(
        {
          message: 'An error occurred while adding the blocking issue to the issue. Validation failed: Target issue has already been taken',
        },
        { status: 422 },
      );
    }
  });
  await actions.CREATE_WORKTREE();
  withState(stateFile, { state: 'complete', tries: 1 });
  writeFileSync(path.join(path.dirname(stateFile), 'blocked-by.md'), '#7\n');
  await actions.COMMENT();
  expect(paths(github.requests)).toEqual(['GET /repos/owner/name/issues/7', 'POST /repos/owner/name/issues/12/dependencies/blocked_by']);
  expect(readState()).toEqual({ state: 'not-started', tries: 1 });
});

/** An agent can wait on several issues, one `#N` per line (#1758). Each gets its own link, and none is filed as new. */
test('COMMENT on an agent blocked by several issues links each and files none', async () => {
  const { stateFile, github, actions } = setup({ restarts: true }, ({ method, url }) => {
    if (method === 'GET' && url.endsWith('/issues/1')) {
      return { number: 1, id: 100 };
    }
    if (method === 'GET' && url.endsWith('/issues/2')) {
      return { number: 2, id: 200 };
    }
  });
  await actions.CREATE_WORKTREE();
  writeFileSync(path.join(path.dirname(stateFile), 'blocked-by.md'), '#1\n#2\n');
  await actions.COMMENT();
  expect(paths(github.requests)).not.toContain('POST /repos/owner/name/issues');
  const links = github.requests.filter(({ url }) => url.endsWith('/dependencies/blocked_by')).map(({ body }) => body);
  expect(links).toEqual([{ issue_id: 100 }, { issue_id: 200 }]);
});

/** A blocker with no issue yet is written as a title and body. tf files it and links it, so the work it waits on is tracked (#1463). */
test('COMMENT on an agent blocked by work with no issue yet files that issue and links it', async () => {
  const { stateFile, github, actions } = setup({ restarts: true }, ({ method, url }) =>
    method === 'POST' && url.endsWith('/repos/owner/name/issues') ? { number: 30, id: 3000, html_url: 'https://github.com/owner/name/issues/30' } : undefined,
  );
  await actions.CREATE_WORKTREE();
  writeFileSync(path.join(path.dirname(stateFile), 'comment.md'), 'Blocked: gh needs a blocked-by read first.');
  writeFileSync(path.join(path.dirname(stateFile), 'blocked-by.md'), '# gh reads blocked-by links\n\nThe issue machine needs them.\n');
  await actions.COMMENT();
  expect(paths(github.requests)).toEqual(['POST /repos/owner/name/issues', 'POST /repos/owner/name/issues/12/dependencies/blocked_by']);
  expect(github.requests[0]?.body).toMatchObject({ title: 'gh reads blocked-by links', body: 'The issue machine needs them.' });
  expect(github.requests[1]?.body).toEqual({ issue_id: 3000 });
});

/** Delivery belongs to the parent machine. An issue's agent keeps its state file after delivery so tf can tell the run is done. */
test('DELIVER runs the parent deliver and keeps the state file when the parent says so', async () => {
  const { dir, stateFile, delivered, actions } = setup();
  await actions.CREATE_WORKTREE();
  await actions.DELIVER();
  expect(delivered).toEqual([dir]);
  expect(existsSync(stateFile)).toBe(true);
});

/** A pull request's state file is removed after delivery, so its next comment or conflict starts a fresh run. */
test('DELIVER deletes the state file when the parent says so', async () => {
  const { stateFile, delivered, actions } = setup({ stateFile: '.state/pr/agent.json', keepStateFile: false });
  await actions.CREATE_WORKTREE();
  await actions.DELIVER();
  expect(delivered).toHaveLength(1);
  expect(existsSync(stateFile)).toBe(false);
});

/** WAIT must not touch GitHub, launch an agent or deliver, since it runs every tick. */
test('WAIT does nothing', async () => {
  const { github, launched, delivered, actions } = setup();
  await actions.WAIT();
  expect([github.requests, launched, delivered]).toEqual([[], [], []]);
});
