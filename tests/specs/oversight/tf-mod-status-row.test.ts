/**
 * The status row's review and release buttons, beside the state of main (#571).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { claudeSession, claudeVersion, startClaude } from '../../claude-code.ts';
import { pressUntil } from '../../press-until.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// In release-due, main's head is c…, with 3 commits since v2026.11.01-aaaaaaa. Main only moves on a passing train, so its head is the release (#1810).
const HEAD = 'c'.repeat(40);

const isRelease = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/releases');

const start = async (terminal: Parameters<typeof startClaude>[0]) => {
  const { log, next } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/release-due', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/tests running \(plain\)\s+review\s+release due/)).toBeVisible({ timeout: 15_000 });
  return { term, log, next };
};

// The focus ring draws its element in reverse video. Read by cell, since the emoji ahead of it on the row is two cells wide.
const ringed = (term: ReturnType<typeof startClaude>) => () =>
  Array.from({ length: 40 }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: 160 }, (__, col) => term._getCharAt(row, col))
      .filter(cell => cell.reverse)
      .map(cell => cell.data)
      .join(''),
  );

// The release test starts its own session: once it cuts a release, the status row may no longer say one is due.
const session = claudeSession(start);

// Down from the status row rings the first issue, and Escape there gives the prompt the keys back.
const backToPrompt = async (term: ReturnType<typeof startClaude>) => {
  const onFirst = () => ringed(term)().some(text => /#91 /.test(text));
  await pressUntil(term, '\x1b[B', onFirst, { timeout: 15_000 });
  term.write('\x1b');
  await vi.waitFor(
    () => {
      if (onFirst()) {
        throw new Error('not yet');
      }
    },
    { timeout: 15_000 },
  );
};

/** With a release due, both buttons show on the same row as main's state. */
test('It shows the review and release buttons on the status row, beside the state of main', async () => {
  const { term } = session();
  await expectTerminal(term.getByText(/review\s+release due/)).toBeVisible();
});

/** The review site runs locally, so the pane shows its localhost URL; Enter again, on the ring's back button, closes it. */
test("Enter on the review button opens the review site's URL, and back closes it", async () => {
  const { term } = session();
  // ctrl+x tab gives the pane the keys and rings the first issue; Up rings the status, and right walks the row.
  term.write('\x18');
  term.write('\t');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/#91 /));
  term.write('\x1b[A');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/tests running \(plain\)$/));
  term.write('\x1b[C');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/^review$/));
  term.write('\r');
  await expectTerminal(term.getByText(/http:\/\/localhost:\d+\//)).toBeVisible({ timeout: 15_000 });
  // The ring starts on the way back. Enter before it lands there missed back and left the URL up (#2810).
  await expect.poll(ringed(term)).toContain('← back');
  term.write('\r');
  await expectTerminal(term.getByText(/http:\/\/localhost:\d+\//)).notToBeVisible();
  await expectTerminal(term.getByText(/review\s+release due/)).toBeVisible();
  await backToPrompt(term);
});

/**
 * In release-due, main's head is c…, with 3 commits since v2026.11.01-aaaaaaa. Main only moves on a passing train, so its
 * head is the release (#1810). Nothing posts until Kevin confirms.
 */
test("Enter on the release button asks first, and confirming cuts a GitHub Release at main's head", async ({ terminal }) => {
  const { term, log, next } = await start(terminal);
  term.write('\x18');
  term.write('\t');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/#91 /));
  term.write('\x1b[A');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/tests running \(plain\)$/));
  term.write('\x1b[C');
  term.write('\x1b[C');
  await expect.poll(ringed(term)).toContain('release due');
  term.write('\r');
  await expectTerminal(term.getByText(/Release ccccccc as v\d{4}\.\d{2}\.\d{2}-ccccccc\?/)).toBeVisible();
  await expectTerminal(term.getByText('3 commits since v2026.11.01-aaaaaaa')).toBeVisible();
  expect(requestLog(log).filter(isRelease)).toEqual([]);
  // The dialog takes no keys for a moment after it shows: Down until the ring leaves Release, then back up to it.
  await expect
    .poll(
      () => {
        // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read the whole screen.
        const moved = term._getScreenText().includes('❯ 2. Cancel');
        if (!moved) {
          term.write('\x1b[B');
        }
        return moved;
      },
      { interval: 200 },
    )
    .toBe(true);
  // An Enter after a quick Down and Up is dropped: let the Down land first.
  await new Promise(resolve => {
    setTimeout(resolve, 300);
  });
  term.write('\x1b[A');
  await expectTerminal(term.getByText('❯ 1. Release')).toBeVisible();
  term.write('\r');
  const release = JSON.parse((await next(isRelease)).body);
  expect(release.target_commitish).toBe(HEAD);
  expect(release.tag_name).toMatch(/^v\d{4}\.\d{2}\.\d{2}-ccccccc$/);
});
