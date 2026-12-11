/**
 * Issue rows whose pull request merged turn purple, hold, then fade out, so Kevin sees what landed before it leaves
 * the list (#367).
 */
import { vi } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test, type TerminalFactory } from 'curtaincall/vitest';

type Term = Awaited<ReturnType<typeof startTf>>['term'];

const MERGED_PURPLE = 'a371f7';
const FADE_MS = 800;
const HOLD_MS = 100;

// #41 and #40 are open, then both close at once; #39 stays open. #41 is the newest, on the bottom row.
const pane = async (terminal: TerminalFactory, { hold = HOLD_MS, fade = FADE_MS } = {}) => {
  const requests = await proxyRequests();
  const { term } = await startTf(terminal, {
    fixture: 'pr-pane/fading',
    log: requests.log,
    env: { GH_TOKEN: 'gho_fading', TF_WATCH_MS: '200', TF_FADE_MS: String(fade), TF_FADE_HOLD_MS: String(hold) },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#41\s+●\s+Merges second/)).toBeVisible();
  return { term, merge: () => proxyEnv('pr-pane/fading-merged', requests.log) };
};

const titleCell = (term: Term, title: string) => {
  const [cell] = term.getByText(title).cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's style
  return cell === undefined ? undefined : term._getCharAt(cell.row, cell.col);
};

const highlighted = (term: Term, title: string) =>
  vi.waitFor(() => {
    if (!titleCell(term, title)?.reverse) {
      throw new Error(`${title} is not highlighted`);
    }
  });

/** Both merged rows show ✅ and then leave the pane, while the issue that stays open is untouched. */
test('Merged issue rows turn purple, then disappear once they have faded', async ({ terminal }) => {
  const { term, merge } = await pane(terminal);
  merge();
  await expectTerminal(term.getByText(/#41\s+✅\s+Merges second/)).toBeVisible();
  await expectTerminal(term.getByText(/#40\s+✅\s+Merges first/)).toBeVisible();
  await expectTerminal(term.getByText('Merges second')).notToBeVisible({ timeout: (HOLD_MS + FADE_MS) * 3 });
  await expectTerminal(term.getByText('Merges first')).notToBeVisible();
  await expectTerminal(term.getByText(/#39\s+●\s+Stays open/)).toBeVisible();
}, 30_000);

/** A row under the highlight doesn't fade from under Kevin. It fades once he moves off it. */
test('A selected merged row stays at full purple while selected, and fades out once the selection moves off', async ({ terminal }) => {
  const { term, merge } = await pane(terminal);
  term.keyUp();
  await highlighted(term, 'Merges second');
  merge();
  await expectTerminal(term.getByText(/#41\s+✅\s+Merges second/)).toBeVisible();
  // #40 faded from the same moment; once it is gone, #41's fade would have ended too.
  await expectTerminal(term.getByText('Merges first')).notToBeVisible({ timeout: (HOLD_MS + FADE_MS) * 3 });
  await expectTerminal(term.getByText('Merges second')).toHaveFgColor(MERGED_PURPLE);
  await highlighted(term, 'Merges second');
  term.keyUp();
  await highlighted(term, 'Stays open');
  await expectTerminal(term.getByText('Merges second')).notToBeVisible({ timeout: (HOLD_MS + FADE_MS) * 3 });
}, 40_000);

/** A merged row holds at full purple before it starts to fade, so a merge is not gone before Kevin can see it (#457). */
test('A merged issue row holds at full purple, then fades out', async ({ terminal }) => {
  const hold = 1500;
  const fade = 300;
  const { term, merge } = await pane(terminal, { hold, fade });
  merge();
  await expectTerminal(term.getByText(/#41\s+✅\s+Merges second/)).toBeVisible();
  // Past the whole fade, but still inside the hold.
  await new Promise(resolve => {
    setTimeout(resolve, fade + 200);
  });
  await expectTerminal(term.getByText(/#41\s+✅\s+Merges second/)).toBeVisible();
  await expectTerminal(term.getByText('Merges second')).toHaveFgColor(MERGED_PURPLE);
  await expectTerminal(term.getByText('Merges second')).notToBeVisible({ timeout: (hold + fade) * 3 });
}, 30_000);
