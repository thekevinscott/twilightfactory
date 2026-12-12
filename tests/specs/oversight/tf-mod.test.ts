/**
 * The core of tf's Claude Code mod: the pane it opens, how it starts tf's loop, and what it tells the model (#543). The
 * other tf-mod-* specs each cover one feature on top of these.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeSession, claudeVersion, loopJournal, startClaude, systemdCalls } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// tf's mod, in real Claude Code, in a clone of the repository the fixture answers for.
const start = async (terminal: Parameters<typeof startClaude>[0], cols: number, fixture = 'pr-pane/recent', extra: Record<string, string> = {}) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv(fixture, log), GH_TOKEN: 'gho_mod', ...extra };
  const term = startClaude(terminal, { mod, env, cols, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  return { term, log };
};

// One session for the tests that only read the pane or move its ring and hand the keys back (#2933).
const shared = claudeSession(async terminal => {
  const session = await start(terminal, 160);
  await expectTerminal(session.term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  return session;
});

/** The pane opens by itself in a wide enough terminal. The mod only reads: it sends nothing but GETs to GitHub. */
test.skip('It shows the state of main and the issues in a pane nobody asked for', async () => {
  const { term, log } = shared();
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible();
  await expectTerminal(term.getByText(/#90 /)).toBeVisible();
  // The mod only reads: it changes nothing on GitHub.
  expect(requestLog(log).filter(({ method, url }) => url.includes('api.github.com') && method !== 'GET')).toEqual([]);
});

/** At 100 columns the pane doesn't open unasked, so the slash command must still open it. */
test.skip('It opens the pane from /twilightfactory in a terminal too narrow to seat it unasked', async ({ terminal }) => {
  const { term } = await start(terminal, 100);
  term.submit('/twilightfactory');
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible();
});

const toModel = ({ url, body }: { url: string; body: string }) => url.includes('/v1/messages') && body.includes('twilight factory');

/**
 * The mod adds tf's context to the session's prompt, so the model knows the repository and the commands to use without
 * being told each time.
 */
test.skip('It tells the model what tf is and how to read its state and file issues', async ({ terminal }) => {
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

/** Nothing in tf waits on Kevin, so the prompt tells the model to act and report instead of asking. */
test.skip('It tells the model to act without asking Kevin for permission', async ({ terminal }) => {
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

/**
 * The unit is named for the repo, restarts on a clean exit, and stops once no session's unit wants it. Only GH_TOKEN is
 * passed through by name.
 */
test.skip("It starts tf's loop as a systemd user unit named for the repository, stopped once no unit wants it", async ({ terminal }) => {
  const { calls, cwd } = await startLogged(terminal);
  await expect
    .poll(() => calls().find(unit('tf-run-')), { timeout: 15_000 })
    .toEqual([
      '--user',
      '--collect',
      '--unit=tf-run-thekevinscott-twilightfactory',
      '--property=StopWhenUnneeded=yes',
      '--property=Restart=on-success',
      '--property=RestartSec=1',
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

/** ctrl+x tab gives the pane the keys and rings the first row at once; Down moves the ring to the next issue. */
test.skip('It walks the issues in the pane with the arrow keys', async () => {
  const { term } = shared();
  await expectTerminal(term.getByText(/#90 /)).toBeVisible({ timeout: 15_000 });
  // ctrl+x tab gives the pane the keys and rings the first row at once.
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('\x1b[B');
  await expect.poll(holdsFocus(term, '#90 Open since last week')).toBe(true);
  // Leave the shared session as found: ring back on the first row, keys back to the prompt.
  term.write('\x1b[A');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('\x1b');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(false);
});

/**
 * ctrl+x tab rings the first row at once (#565), so no arrow is needed. The view shows the byline, the body to its last
 * line, and each comment with its author and date.
 */
test.skip('It opens the issue on Enter: its header, body and comments', async ({ terminal }) => {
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

/** A title that wrapped would push the next issue down a row and break the table's columns. */
test.skip('It cuts a long issue title to one row of the pane', async ({ terminal }) => {
  const { term } = await start(terminal, 160, 'tf-mod/long-title');
  await expectTerminal(term.getByText(/#90 /)).toBeVisible({ timeout: 15_000 });
  const [long] = term.getByText('#91 A title long enough').cells;
  const [next] = term.getByText('#90 Open since last week').cells;
  expect(next.row).toBe(long.row + 1);
  expect(term.getByText('further down the pane than it belongs').cells).toEqual([]);
});

/** An issue with an open pull request shows 🏷️ and a full dot; an unclaimed one shows an empty dot. */
test.skip("It heads each issue with the icon of its state in tf's issue machine", async ({ terminal }) => {
  const { term } = await start(terminal, 160, 'tf-mod/issue-states');
  await expectTerminal(term.getByText(/🏷️ +● #91 Open and in review/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/◯ #90 Open since last week/)).toBeVisible();
});

/**
 * The session's unit tails /dev/null until Claude Code's pid exits, and wants the loop's unit. It starts first, so the
 * loop is wanted from the moment it starts and stops after the last session.
 */
test.skip('It starts a unit that lives as long as this Claude Code process and wants the loop, so the loop stops after the last session exits', async ({
  terminal,
}) => {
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

/**
 * #51 and #55 merged and edited specs. Test changes are checked in the review step instead (#747). The loop's journal says
 * GitHub changed three times, so the mod refreshes four times (#749).
 */
test.skip('It starts no spec reviewer on a merged pull request that edits a spec', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const journal = loopJournal();
  startClaude(terminal, {
    mod,
    env: { ...proxyEnv('tf-mod/merged-spec-edit', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: journal.file },
    cols: 160,
    cwd: gitRepo(),
  });
  const stateReads = () => requestLog(loopLog(log)).filter(({ method, url }) => method === 'GET' && url.includes('/actions/workflows/tests.yml/runs')).length;
  await expect.poll(stateReads, { timeout: 30_000 }).toBeGreaterThan(0);
  await journal.refreshes(stateReads, 3);
  expect(requestLog(log).filter(({ url, body }) => url.includes('/v1/messages') && /Pull request #5[15]\b/.test(String(body)))).toEqual([]);
  expect(requestLog(log).filter(({ url, body }) => url.includes('api.github.com/graphql') && String(body).includes('MergedPullRequests'))).toEqual([]);
  expect(requestLog(log).filter(({ method, url }) => method === 'POST' && url.includes('/comments'))).toEqual([]);
}, 60_000);

/**
 * tf comments on an issue when it asks Kevin: on #90, whose agent's worktree is there with no agent in it. Issue #93, for
 * a failing main, carries the same comment, but its fixer never waits on Kevin (#1481).
 */
test.skip('It shows the question icon on the issues tf asked Kevin about, and never on a red issue', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('tf-mod/needs-kevin', log), GH_TOKEN: 'gho_mod' };
  const cwd = gitRepo();
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'issue-90', '.worktrees/issue-90'], { cwd, stdio: 'ignore' });
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/🙋 +● #90 Open since last week/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/🏷️ +● #91 Open and in review/)).toBeVisible();
  await expectTerminal(term.getByText(/#93 Main fails at aaa/)).toBeVisible();
  expect(term.getByText(/🙋 +● #93 Main fails at aaa/).cells).toEqual([]);
});

/**
 * A notice that names an issue, such as a conflict on #91, stays out of the chat, and raw journal lines like `main: STOP` never show.
 */
test.skip("It shows tf's notices that name no issue in the chat, and leaves the rest out", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const journal = path.join(mkdtempSync(path.join(tmpdir(), 'tf-journal-')), 'journal');
  writeFileSync(journal, ['main: STOP', 'notice: pulled main to abc1234', 'notice: #91 has conflicts: started the conflict resolver', ''].join('\n'));
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: journal };
  const term = startClaude(terminal, { mod, env, cols: 100, cwd: gitRepo() });
  await expectTerminal(term.getByText('tf: pulled main to abc1234')).toBeVisible({ timeout: 15_000 });
  expect(term.getByText('has conflicts').cells).toEqual([]);
  expect(term.getByText('main: STOP').cells).toEqual([]);
});

/**
 * #41 and #40 are open, then both close at once, and the loop's journal says GitHub changed (#749); #39 stays open.
 * COLORTERM is set so Claude Code draws the exact purple rather than the 256-colour palette's.
 */
test.skip('It keeps a merged issue as a purple row, then fades it out of the pane', async ({ terminal }) => {
  const hold = 1500;
  const fade = 1500;
  // Without COLORTERM, Claude Code rounds the purple to the 256-colour palette.
  const journal = loopJournal();
  const env = { COLORTERM: 'truecolor', TF_JOURNAL: journal.file, TF_FADE_HOLD_MS: String(hold), TF_FADE_MS: String(fade) };
  const { term, log } = await start(terminal, 160, 'pr-pane/fading', env);
  await expectTerminal(term.getByText(/#41 Merges second/)).toBeVisible({ timeout: 15_000 });
  proxyEnv('pr-pane/fading-merged', log);
  journal.write('changed: issues');
  await expectTerminal(term.getByText(/✅ +● #41 Merges second/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/✅ +● #40 Merges first/)).toBeVisible();
  await expectTerminal(term.getByText('Merges second')).toHaveFgColor('a371f7');
  await expectTerminal(term.getByText('Merges second')).notToBeVisible({ timeout: (hold + fade) * 3 });
  await expectTerminal(term.getByText('Merges first')).notToBeVisible();
  await expectTerminal(term.getByText(/#39 Stays open/)).toBeVisible();
}, 40_000);

/** pr-pane/many has 12 open issues, #112 down to #101, and all of them must show without scrolling. */
test.skip('It opens the pane tall enough to show every issue, not a third of the terminal', async ({ terminal }) => {
  // pr-pane/many has 12 open issues, #112 down to #101.
  const { term } = await start(terminal, 160, 'pr-pane/many');
  await expectTerminal(term.getByText(/#112 /)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#101 /)).toBeVisible();
});

/** `a` in the issue view adds .worktrees/issue-91 and sends the agent its task with the issue's URL. */
test.skip('It starts an agent on the open issue from its start agent button, in a worktree of its own', async ({ terminal }) => {
  const { log, next } = await proxyRequests();
  const cwd = gitRepo();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('claude-code/issue-view', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('\r');
  await expectTerminal(term.getByText('start agent')).toBeVisible({ timeout: 15_000 });
  term.write('a');
  const toAgent = ({ url, body: sent }: { url: string; body: string }) => url.includes('/v1/messages') && sent.includes('Work on issue #91');
  const { body } = await next(toAgent);
  expect(body).toContain('https://github.com/thekevinscott/twilightfactory/issues/91');
  expect(existsSync(path.join(cwd, '.worktrees/issue-91'))).toBe(true);
}, 60_000);
