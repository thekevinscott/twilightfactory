/** The context and tools tf gives its chat: what tf is, the repository, and read-only views of pull requests, issues and runs on `main`. */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test, type TerminalFactory } from 'curtaincall/vitest';

const session = fileURLToPath(new URL('./session.mjs', import.meta.url));

// In a repo whose origin is the one the fixture answers for, not this checkout's.
const chatIn = (terminal: TerminalFactory, cwd: string, ...tools: string[]) =>
  terminal(['env', '-C', cwd, 'node', session, ...tools].join(' '), { cols: 300, env: { ...proxyEnv('chat-context/repo'), GH_TOKEN: 'gho_chat' } });

const chat = (terminal: TerminalFactory, ...tools: string[]) => chatIn(terminal, gitRepo(), ...tools);

/** The chat gets tf's four read tools, so it can answer questions about the repo's state without `gh`. */
test.skip('It registers the tf tools', async ({ terminal }) => {
  const term = chat(terminal);
  await expectTerminal(term.getByText('TOOLS tf_state tf_pull_requests tf_issues tf_ci_runs')).toBeVisible();
});

/** The system prompt names tf, the GitHub repository and the project directory, so the chat knows where it runs. */
test.skip('It tells the chat what tf is and which repository it runs on', async ({ terminal }) => {
  const cwd = gitRepo();
  const term = chatIn(terminal, cwd);
  await expectTerminal(term.getByText('runs inside tf (twilight factory)')).toBeVisible();
  await expectTerminal(term.getByText('GitHub repository: thekevinscott/twilightfactory')).toBeVisible();
  await expectTerminal(term.getByText(`Project directory: ${cwd}`)).toBeVisible();
});

/** Pull requests show state, draft, author and branch in one line each, including recently merged ones. */
test.skip('It lists open and recently closed pull requests, one per line', async ({ terminal }) => {
  const term = chat(terminal, 'tf_pull_requests');
  await expectTerminal(term.getByText('#101 open "Open fixture pull request" by thekevinbot from fixture-open')).toBeVisible();
  await expectTerminal(term.getByText('#102 open draft "Draft fixture pull request"')).toBeVisible();
  await expectTerminal(term.getByText('#100 merged "Merged fixture pull request"')).toBeVisible();
});

/** Issues that already have a pull request are left out, so the list shows only work nobody has started. */
test.skip('It lists open issues without pull requests', async ({ terminal }) => {
  const term = chat(terminal, 'tf_issues');
  await expectTerminal(term.getByText('#55 "Fixture issue" [red] https://github.com/thekevinscott/twilightfactory/issues/55')).toBeVisible();
  await expectTerminal(term.getByText('RESULT tf_issues')).toBeVisible();
  await expectTerminal(term.getByText('#101 "Open fixture pull request"')).notToBeVisible();
});

/** Runs on `main` show workflow, status, conclusion, commit and time, so the chat can tell why `main` is failing. */
test.skip('It lists recent test runs on main', async ({ terminal }) => {
  const term = chat(terminal, 'tf_ci_runs');
  await expectTerminal(term.getByText('plain in_progress 1234567 2026-11-24T11:00:00Z')).toBeVisible();
  await expectTerminal(term.getByText('measured completed failure abcdef0 2026-11-24T10:00:00Z')).toBeVisible();
});
