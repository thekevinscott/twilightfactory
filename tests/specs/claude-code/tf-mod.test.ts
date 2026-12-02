import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// tf's mod, in real Claude Code, in a clone of the repository the fixture answers for.
const start = async (terminal: Parameters<typeof startClaude>[0], cols: number) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' };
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

test('It opens the pane from /tf in a terminal too narrow to seat it unasked', async ({ terminal }) => {
  const { term } = await start(terminal, 100);
  term.submit('/tf');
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
