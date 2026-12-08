import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';

const session = fileURLToPath(new URL('./session.mjs', import.meta.url));

// In a repo whose origin is the fixture's, not this checkout's, whose origin moved to thekevinbot/ (#1888).
const chat = (terminal, { fixture = 'chat-context/repo', log, args = {} }: { fixture?: string; log?: string; args?: object }, ...tools: string[]) =>
  terminal(['env', '-C', gitRepo(), 'node', session, ...tools].join(' '), {
    cols: 300,
    env: { ...proxyEnv(fixture, log), GH_TOKEN: 'gho_chat', TOOL_ARGS: JSON.stringify(args) },
  });

test('It tells the chat it files issues and answers questions, and does not write code', async ({ terminal }) => {
  const term = chat(terminal, {});
  await expectTerminal(term.getByText("You file Kevin's issues and answer his questions")).toBeVisible();
  await expectTerminal(term.getByText("You don't write code")).toBeVisible();
  await expectTerminal(term.getByText('tf_file_issue')).toBeVisible();
});

test('It tells the chat that the fixer handles a red main and to keep replies short', async ({ terminal }) => {
  const term = chat(terminal, {});
  await expectTerminal(term.getByText("A red main is the fixer's job, not yours or Kevin's.")).toBeVisible();
  await expectTerminal(term.getByText('STOP with a red issue open is correct')).toBeVisible();
  await expectTerminal(term.getByText('Keep replies short.')).toBeVisible();
});

test('It registers the chat tools, and none that orchestrates agents', async ({ terminal }) => {
  const term = chat(terminal, {});
  await expectTerminal(term.getByText(/TOOLS .*tf_file_issue/)).toBeVisible();
  await expectTerminal(term.getByText(/TOOLS .*tf_status/)).toBeVisible();
  await expectTerminal(term.getByText('TOOLS tf_state tf_pull_requests tf_issues tf_ci_runs tf_status tf_file_issue')).toBeVisible();
  await expectTerminal(term.getByText(/tf_dispatch/)).notToBeVisible();
});

test('It tells the chat that tf orchestrates by rule, not the chat', async ({ terminal }) => {
  const term = chat(terminal, {});
  await expectTerminal(term.getByText('tf does the orchestration by rule')).toBeVisible();
  await expectTerminal(term.getByText("Don't start agents, close pull requests or answer agents' questions")).toBeVisible();
  await expectTerminal(term.getByText(/subagent_supervisor/)).notToBeVisible();
});

test('It tells the chat to quote Kevin only where fit, cleaned up, and never to put profanity in issues', async ({ terminal }) => {
  const term = chat(terminal, {});
  await expectTerminal(term.getByText('Quote Kevin where his words are fit for an issue, cleaned up as needed; otherwise paraphrase.')).toBeVisible();
  await expectTerminal(term.getByText('Never put profanity in issues.')).toBeVisible();
  await expectTerminal(term.getByText("Kevin's own words quoted")).notToBeVisible();
});

test("It files an issue with Kevin's words in the body", async ({ terminal }) => {
  const requests = await proxyRequests();
  const issue = { title: 'Status row flickers', body: 'Kevin: "the status row flickers when a run starts"' };
  const term = chat(terminal, { fixture: 'chat-context/file-issue', log: requests.log, args: { tf_file_issue: issue } }, 'tf_file_issue');
  const post = await requests.next(({ method, url }) => method === 'POST' && url.endsWith('/repos/thekevinscott/twilightfactory/issues'));
  expect(JSON.parse(post.body as string)).toEqual(issue);
  await expectTerminal(term.getByText('Filed #311 https://github.com/thekevinscott/twilightfactory/issues/311')).toBeVisible();
});

test('It files an issue with labels', async ({ terminal }) => {
  const requests = await proxyRequests();
  const issue = { title: 'Later', body: 'Kevin: "not now"', labels: ['icebox'] };
  chat(terminal, { fixture: 'chat-context/file-issue', log: requests.log, args: { tf_file_issue: issue } }, 'tf_file_issue');
  const post = await requests.next(({ method, url }) => method === 'POST' && url.endsWith('/repos/thekevinscott/twilightfactory/issues'));
  expect(JSON.parse(post.body as string)).toEqual(issue);
});

test('It answers status across the state, agents, issues, pull requests and CI in one call', async ({ terminal }) => {
  const term = chat(terminal, {}, 'tf_status');
  await expectTerminal(term.getByText('RESULT tf_status')).toBeVisible();
  await expectTerminal(term.getByText('State: not known yet')).toBeVisible();
  await expectTerminal(term.getByText('Agents: none')).toBeVisible();
  await expectTerminal(term.getByText('#55 "Fixture issue" [red]')).toBeVisible();
  await expectTerminal(term.getByText('#101 open "Open fixture pull request"')).toBeVisible();
  await expectTerminal(term.getByText('plain in_progress 1234567')).toBeVisible();
});
