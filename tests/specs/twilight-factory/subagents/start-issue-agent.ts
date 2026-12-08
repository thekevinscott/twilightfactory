import { expect as expectTerminal } from 'curtaincall';
import { vi } from 'vitest';

type Term = Awaited<ReturnType<typeof startTf>>['term'];

const selected = (term: Term) => {
  const [cell] = term.getByText('#91').cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's reverse-video flag
  return cell !== undefined && term._getCharAt(cell.row, cell.col).reverse;
};

// #91 is the newest open issue, so Up from the input box selects it; a starts its agent.
export const startIssueAgent = async (term: Term) => {
  await expectTerminal(term.getByText(/#91\s+●/)).toBeVisible({ timeout: 15_000 });
  term.keyUp();
  await vi.waitFor(() => {
    if (!selected(term)) {
      throw new Error('#91 is not selected');
    }
  });
  term.write('a');
};
