import { expect, vi } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

type Term = Awaited<ReturnType<typeof startTf>>['term'];

const highlighted = (term: Term, number: string) => {
  const [cell] = term.getByText(number).cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's reverse-video flag
  return cell !== undefined && term._getCharAt(cell.row, cell.col).reverse;
};

// The pr-pane/approval fixture (#519): issue #55 has two drafts waiting on Kevin's approval. #61 refers to it and
// changes one file, +8 −2; #62 fixes it and changes three files. #63 waits on Kevin too, for another issue.
const openIssue = async (terminal: Parameters<typeof startTf>[0], token: string) => {
  const { term, log } = await startTf(terminal, { fixture: 'pr-pane/approval', env: { GH_TOKEN: token }, cols: 120, rows: 40 });
  await expectTerminal(term.getByText(/#55\s+🙋/)).toBeVisible({ timeout: 15_000 });
  term.keyUp();
  await vi.waitFor(() => {
    if (!highlighted(term, '#55')) { throw new Error('#55 is not highlighted'); }
  });
  term.keyEnter();
  await expectTerminal(term.getByText('Kevin, this needs you')).toBeVisible();
  return { term, log };
};

// GitHub's client spaces its writes about a second apart.
const WRITES = 5000;

// The GraphQL mutation that turns a draft ready.
const MARK_READY = 'ReadyForReview';

const requests = (log: string, method: string, part: string) =>
  requestLog(log).filter(request => request.method === method && (request.url.includes(part) || request.body.includes(part)));

test('The drilldown of an issue waiting on Kevin says in one line which PR to approve, and shows its summary and files', async ({ terminal }) => {
  const { term } = await openIssue(terminal, 'gho_approval_show');
  await expectTerminal(term.getByText(/Needs you: approve or reject PR #61\b/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('Before: main red, no red issue, file a red issue.')).toBeVisible();
  await expectTerminal(term.getByText(/packages\/state-machine\/state\.ts\s+\+8 −2/)).toBeVisible();
  await expectTerminal(term.getByText(/y approve · n reject · d diff/)).toBeVisible();
  await expectTerminal(term.getByText(/#62\b/)).toBeVisible();
  await expectTerminal(term.getByText(/#63\b/)).notToBeVisible();
}, 30_000);

test('d shows the PR diff in the review view, and Esc goes back to the issue', async ({ terminal }) => {
  const { term } = await openIssue(terminal, 'gho_approval_diff');
  await expectTerminal(term.getByText(/Needs you: approve or reject PR #61\b/)).toBeVisible({ timeout: 15_000 });
  term.write('d');
  await expectTerminal(term.getByText('return "FILE_FLAKE";')).toBeVisible();
  await expectTerminal(term.getByText(/Review\s+PR #61/)).toBeVisible();
  term.keyEscape();
  await expectTerminal(term.getByText('Kevin, this needs you')).toBeVisible();
}, 30_000);

test('y, then y again, marks the PR ready, which is how Kevin approves it', async ({ terminal }) => {
  const { term, log } = await openIssue(terminal, 'gho_approval_yes');
  await expectTerminal(term.getByText(/Needs you: approve or reject PR #61\b/)).toBeVisible({ timeout: 15_000 });
  term.write('y');
  await expectTerminal(term.getByText(/Approve PR #61\?/)).toBeVisible();
  expect(requests(log, 'POST', MARK_READY)).toHaveLength(0);
  term.write('y');
  await vi.waitFor(() => {
    const [request] = requests(log, 'POST', MARK_READY);
    if (!request?.body.includes('PR_node61')) { throw new Error('PR #61 was not marked ready'); }
  }, { timeout: WRITES });
}, 30_000);

test('n, then n again, closes the PR with a comment that Kevin does not approve it', async ({ terminal }) => {
  const { term, log } = await openIssue(terminal, 'gho_approval_no');
  await expectTerminal(term.getByText(/Needs you: approve or reject PR #61\b/)).toBeVisible({ timeout: 15_000 });
  term.write('n');
  await expectTerminal(term.getByText(/Reject PR #61\?/)).toBeVisible();
  term.write('n');
  // Closing comes after the comment.
  await vi.waitFor(() => {
    const closed = requests(log, 'PATCH', '/pulls/61').some(request => request.body.includes('closed'));
    const commented = requests(log, 'POST', '/issues/61/comments').some(request => request.body.includes('does not approve'));
    if (!closed) { throw new Error('PR #61 was not closed'); }
    if (!commented) { throw new Error('no comment on PR #61'); }
  }, { timeout: WRITES });
}, 30_000);

test('Any other key cancels the confirmation', async ({ terminal }) => {
  const { term, log } = await openIssue(terminal, 'gho_approval_cancel');
  await expectTerminal(term.getByText(/Needs you: approve or reject PR #61\b/)).toBeVisible({ timeout: 15_000 });
  term.write('y');
  await expectTerminal(term.getByText(/Approve PR #61\?/)).toBeVisible();
  term.write('x');
  await expectTerminal(term.getByText(/Approve PR #61\?/)).notToBeVisible();
  term.write('y');
  await expectTerminal(term.getByText(/Approve PR #61\?/)).toBeVisible();
  expect(requests(log, 'POST', MARK_READY)).toHaveLength(0);
}, 30_000);
