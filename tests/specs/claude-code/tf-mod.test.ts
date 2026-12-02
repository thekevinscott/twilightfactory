import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { claudeVersion, startClaude, systemdCalls } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// tf's mod, in real Claude Code, in a clone of the repository the fixture answers for.
const start = async (terminal: Parameters<typeof startClaude>[0], cols: number, fixture = 'pr-pane/recent', extra: Record<string, string> = {}) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv(fixture, log), GH_TOKEN: 'gho_mod', ...extra };
  const term = startClaude(terminal, { mod, env, cols, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  return { term, log };
};

test('It shows the state of main and the issues in a pane nobody asked for', async ({ terminal }) => {
  const { term, log } = await start(terminal, 160);
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible();
  await expectTerminal(term.getByText(/#90 /)).toBeVisible();
  // The mod only reads: it changes nothing on GitHub.
  expect(requestLog(log).filter(({ method, url }) => url.includes('api.github.com') && method !== 'GET')).toEqual([]);
});

test('It opens the pane from /twilightfactory in a terminal too narrow to seat it unasked', async ({ terminal }) => {
  const { term } = await start(terminal, 100);
  term.submit('/twilightfactory');
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible();
});

const toModel = ({ url, body }: { url: string; body: string }) => url.includes('/v1/messages') && body.includes('twilight factory');

test('It tells the model what tf is and how to read its state and file issues', async ({ terminal }) => {
  const { log, next } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  term.submit("what's going on?");
  const { body } = await next(toModel);
  expect(body).toContain('This Claude Code session runs beside tf (twilight factory)');
  expect(body).toContain('GitHub repository: thekevinscott/twilightfactory');
  expect(body).toContain('tf status');
  expect(body).toContain('gh issue create');
  expect(body).toContain('Keep replies short.');
});

test('It tells the model to act without asking Kevin for permission', async ({ terminal }) => {
  const { log, next } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  term.submit("what's going on?");
  const { body } = await next(toModel);
  expect(body).toContain('Never ask Kevin for permission');
});

const startLogged = (terminal: Parameters<typeof startClaude>[0]) => {
  const calls = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const cwd = gitRepo();
  return proxyRequests().then(({ log }) => {
    startClaude(terminal, { mod, env: { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', TF_SYSTEMD_LOG: calls }, cwd });
    return { calls: () => systemdCalls(calls), cwd };
  });
};

const unit = (name: string) => (call: string[]) => call.some(arg => arg.startsWith(`--unit=${name}`));

test("It starts tf's loop as a systemd user unit named for the repository, stopped once no unit wants it", async ({ terminal }) => {
  const { calls, cwd } = await startLogged(terminal);
  await expect.poll(() => calls().find(unit('tf-run-')), { timeout: 15_000 }).toEqual([
    '--user',
    '--collect',
    '--unit=tf-run-thekevinscott-twilightfactory',
    '--property=StopWhenUnneeded=yes',
    `--working-directory=${cwd}`,
    '--setenv=GH_TOKEN',
    'node',
    path.join(path.dirname(mod), 'dist/cli.js'),
    'run',
  ]);
});

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

test('It walks the issues in the pane with the arrow keys', async ({ terminal }) => {
  const { term } = await start(terminal, 160);
  await expectTerminal(term.getByText(/#90 /)).toBeVisible({ timeout: 15_000 });
  // ctrl+x tab gives the pane the keys and rings the first row at once.
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('\x1b[B');
  await expect.poll(holdsFocus(term, '#90 Open since last week')).toBe(true);
});

test('It opens the issue on Enter: its header, body and comments', async ({ terminal }) => {
  const { term } = await start(terminal, 160, 'claude-code/issue-view');
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  // ctrl+x tab rings the first row at once (#565), so no arrow is needed.
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('\r');
  await expectTerminal(term.getByText('thekevinbot · bug')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('Last line of the body')).toBeVisible();
  await expectTerminal(term.getByText('thekevinscott 2026-11-02')).toBeVisible();
  await expectTerminal(term.getByText('Looks right to me')).toBeVisible();
});

test('It cuts a long issue title to one row of the pane', async ({ terminal }) => {
  const { term } = await start(terminal, 160, 'tf-mod/long-title');
  await expectTerminal(term.getByText(/#90 /)).toBeVisible({ timeout: 15_000 });
  const [long] = term.getByText('#91 A title long enough').cells;
  const [next] = term.getByText('#90 Open since last week').cells;
  expect(next.row).toBe(long.row + 1);
  expect(term.getByText('further down the pane than it belongs').cells).toEqual([]);
});

test("It heads each issue with the icon of its state in tf's issue machine", async ({ terminal }) => {
  const { term } = await start(terminal, 160, 'tf-mod/issue-states');
  await expectTerminal(term.getByText(/📝 +#91 Open and in review/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/○ +#90 Open since last week/)).toBeVisible();
});

test('It starts a unit that lives as long as this Claude Code process and wants the loop, so the loop stops after the last session exits', async ({ terminal }) => {
  const { calls } = await startLogged(terminal);
  await expect.poll(() => calls().find(unit('tf-run-')), { timeout: 15_000 }).toBeDefined();
  const session = calls().find(unit('tf-session-')) ?? [];
  const pid = session.at(-3)?.replace('--pid=', '') ?? '';
  expect(session).toEqual([
    '--user',
    '--collect',
    `--unit=tf-session-thekevinscott-twilightfactory-${pid}`,
    '--property=Wants=tf-run-thekevinscott-twilightfactory.service',
    'tail',
    `--pid=${pid}`,
    '-f',
    '/dev/null',
  ]);
  expect(readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')).toContain('--plugin-dir');
  // The session's unit goes first, so the loop is wanted from the moment it starts.
  expect(calls().findIndex(unit('tf-session-'))).toBeLessThan(calls().findIndex(unit('tf-run-')));
});

// Run 7 on main failed and no red issue is open, so the main machine reads FILE_ISSUE.
test('It starts the red fixer as a subagent in a worktree of its own when a run on main fails', async ({ terminal }) => {
  const { log, next } = await proxyRequests();
  const cwd = gitRepo();
  startClaude(terminal, { mod, env: { ...proxyEnv('red-fixer/red', log), GH_TOKEN: 'gho_mod_fixer' }, cols: 160, cwd });
  const toFixer = ({ url, body: sent }: { url: string; body: string }) => url.includes('/v1/messages') && sent.includes('Main is red. Failed tests.yml run 7');
  const { body } = await next(toFixer);
  expect(body).toContain('gh issue create');
  expect(existsSync(path.join(cwd, '.worktrees/red-7'))).toBe(true);
});

// Red issue #40 is open and its fix PR #41 waits on its tests, so no fixer starts.
test("It shows the red fixer's phase on the red issue's row", async ({ terminal }) => {
  const { term } = await start(terminal, 160, 'tf-mod/fixer-waiting');
  await expectTerminal(term.getByText(/#40 main is red at aaa\s+waiting/)).toBeVisible({ timeout: 15_000 });
});

const toAuditor = ({ url, body }: { url: string; body: string }) => url.includes('/v1/messages') && body.includes('flaky');

test('It starts the flake auditor as a subagent from /flakes', async ({ terminal }) => {
  const { log, next } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  term.submit('/flakes');
  const { body } = await next(toAuditor);
  expect(body).toContain('You audit this repository');
  expect(body).toContain('gh run list --workflow tests.yml --branch main');
  expect(body).toContain('Never weaken an assertion');
  await expectTerminal(term.getByText('tf: started the flake auditor')).toBeVisible({ timeout: 15_000 });
});

test('With [agents] auto on, the mod starts a Claude Code agent on the oldest ready issue, at most max_running at a time', async ({ terminal }) => {
  const { log, next } = await proxyRequests();
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[agents]\nauto = true\nmax_running = 1\n');
  startClaude(terminal, { mod, env: { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd });
  const toAgent = ({ url, body: sent }: { url: string; body: string }) => url.includes('/v1/messages') && sent.includes('Work on issue #');
  const { body } = await next(toAgent);
  expect(body).toContain('Work on issue #90: https://github.com/thekevinscott/twilightfactory/issues/90');
  expect(existsSync(path.join(cwd, '.worktrees/issue-90'))).toBe(true);
  expect(existsSync(path.join(cwd, '.worktrees/issue-91'))).toBe(false);
}, 60_000);

const toReviewer = (pr: number) => ({ url, body }: { url: string; body: string }) =>
  url.includes('/v1/messages') && body.includes(`Pull request #${pr} (https://github.com/thekevinscott/twilightfactory/pull/${pr}) merged`);

test('It starts the spec reviewer as a subagent on each merged pull request that edits or deletes a spec', async ({ terminal }) => {
  const { log, next } = await proxyRequests();
  startClaude(terminal, { mod, env: { ...proxyEnv('spec-reviewer/merged', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  const [edited, deleted] = await Promise.all([next(toReviewer(51)), next(toReviewer(55))]);
  expect(edited.body).toContain('tests/specs/gh/gh.test.ts');
  expect(edited.body).toContain('Linked issues: #50.');
  expect(edited.body).not.toContain('The author says this spec change is fine.');
  expect(deleted.body).toContain('tests/specs/gh/conflicts.test.ts');
  expect(deleted.body).toContain('It links no issue.');
  const comments = requestLog(log).filter(({ method, url }) => method === 'POST' && url.includes('/comments'));
  expect(comments.map(({ url }) => url.match(/issues\/(?<pr>\d+)\/comments/)?.groups?.pr).sort()).toEqual(['51', '55']);
});

test('It starts a conflict resolver subagent on a conflicting pull request, once per head', async ({ terminal }) => {
  const { log, next } = await proxyRequests();
  startClaude(terminal, { mod, env: { ...proxyEnv('tf-mod/conflicted', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  const toResolver = ({ url, body: sent }: { url: string; body: string }) => url.includes('/v1/messages') && sent.includes('conflicts with its base');
  const { body } = await next(toResolver);
  expect(body).toContain('https://github.com/thekevinscott/twilightfactory/pull/41');
  expect(body).not.toMatch(/pull\/4[23]\b/);
  const claims = requestLog(log).filter(({ method, url }) => method === 'POST' && url.endsWith('/issues/41/comments'));
  expect(claims).toHaveLength(1);
  expect(String(claims[0]!.body)).toContain('<!-- tf:conflict-resolver sha41 -->');
});

// tf comments on an issue when it asks Kevin: on #90, whose agent's worktree is there with no agent in it, and on
// red issue #93, whose fixer gave up.
test('It shows the question icon on the issues tf asked Kevin about', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('tf-mod/needs-kevin', log), GH_TOKEN: 'gho_mod' };
  const cwd = gitRepo();
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'issue-90', '.worktrees/issue-90'], { cwd, stdio: 'ignore' });
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/🙋 +#90 Open since last week/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/🙋 +#93 Main fails at aaa/)).toBeVisible();
  await expectTerminal(term.getByText(/📝 +#91 Open and in review/)).toBeVisible();
});

test("It shows tf's notices that name no issue in the chat, and leaves the rest out", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const journal = path.join(mkdtempSync(path.join(tmpdir(), 'tf-journal-')), 'journal');
  writeFileSync(journal, ['main: STOP', 'notice: pulled main to abc1234', 'notice: #91 has conflicts: started the conflict resolver', ''].join('\n'));
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: journal };
  const term = startClaude(terminal, { mod, env, cols: 100, cwd: gitRepo() });
  await expectTerminal(term.getByText('tf: pulled main to abc1234')).toBeVisible({ timeout: 15_000 });
  expect(term.getByText('has conflicts').cells).toEqual([]);
  expect(term.getByText('main: STOP').cells).toEqual([]);
});

// #41 and #40 are open, then both close at once; #39 stays open.
test('It keeps a merged issue as a purple row, then fades it out of the pane', async ({ terminal }) => {
  const hold = 1500;
  const fade = 1500;
  // Without COLORTERM, Claude Code rounds the purple to the 256-colour palette.
  const env = { COLORTERM: 'truecolor', TF_REFRESH_MS: '500', TF_FADE_HOLD_MS: String(hold), TF_FADE_MS: String(fade) };
  const { term, log } = await start(terminal, 160, 'pr-pane/fading', env);
  await expectTerminal(term.getByText(/#41 Merges second/)).toBeVisible({ timeout: 15_000 });
  proxyEnv('pr-pane/fading-merged', log);
  await expectTerminal(term.getByText(/✅ +#41 Merges second/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/✅ +#40 Merges first/)).toBeVisible();
  await expectTerminal(term.getByText('Merges second')).toHaveFgColor('a371f7');
  await expectTerminal(term.getByText('Merges second')).notToBeVisible({ timeout: (hold + fade) * 3 });
  await expectTerminal(term.getByText('Merges first')).notToBeVisible();
  await expectTerminal(term.getByText(/#39 Stays open/)).toBeVisible();
}, 40_000);
});

// The pr-pane/approval fixture (#519): issue #55 has two drafts waiting on Kevin's approval, #61 (one file, +8 −2) and #62.
const openApproval = async (terminal: Parameters<typeof startClaude>[0]) => {
  const { term, log } = await start(terminal, 160, 'pr-pane/approval');
  await expectTerminal(term.getByText(/#55 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await vi.waitFor(() => {
    if (!holdsFocus(term, '#55 A red run')()) { throw new Error('#55 does not hold the focus'); }
  });
  term.write('\r');
  await expectTerminal(term.getByText(/Needs you: approve or reject PR #61\b/)).toBeVisible({ timeout: 15_000 });
  return { term, log };
};

const writes = (log: string, method: string, part: string) =>
  requestLog(log).filter(request => request.method === method && (request.url.includes(part) || request.body.includes(part)));

test('It shows the draft an issue waits on Kevin to approve: its summary and files', async ({ terminal }) => {
  const { term } = await openApproval(terminal);
  await expectTerminal(term.getByText('Before: main red, no red issue, file a red issue.')).toBeVisible();
  await expectTerminal(term.getByText(/packages\/state-machine\/state\.ts\s+\+8 −2/)).toBeVisible();
  await expectTerminal(term.getByText(/PR #62\b/)).toBeVisible();
  await expectTerminal(term.getByText(/PR #63\b/)).notToBeVisible();
});

test('y, then y again, marks the draft ready, which is how Kevin approves it', async ({ terminal }) => {
  const { term, log } = await openApproval(terminal);
  term.write('y');
  await expectTerminal(term.getByText(/Approve PR #61\?/)).toBeVisible();
  expect(writes(log, 'POST', 'ReadyForReview')).toEqual([]);
  term.write('y');
  await expect.poll(() => writes(log, 'POST', 'ReadyForReview').some(({ body }) => body.includes('PR_node61')), { timeout: 15_000 }).toBe(true);
});

test('n, then n again, closes the draft with a comment that Kevin does not approve it', async ({ terminal }) => {
  const { term, log } = await openApproval(terminal);
  term.write('n');
  await expectTerminal(term.getByText(/Reject PR #61\?/)).toBeVisible();
  term.write('n');
  await expect.poll(() => writes(log, 'POST', '/issues/61/comments').some(({ body }) => body.includes('does not approve')), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => writes(log, 'PATCH', '/pulls/61').some(({ body }) => body.includes('closed')), { timeout: 15_000 }).toBe(true);
});
