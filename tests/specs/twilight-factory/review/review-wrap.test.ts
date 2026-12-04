import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { openReview, repo } from './review-repos.ts';

test('/review wraps a diff line wider than the window under its + gutter', async ({ terminal }) => {
  const words = Array.from({ length: 40 }, (_, index) => `word${index}`).join(' ');
  const { dir } = repo({ 'long.txt': `${words} TAILMARK\n` });
  const term = await openReview(terminal, dir);
  await expectTerminal(term.getByText('+word0 word1')).toBeVisible();
  await expectTerminal(term.getByText('TAILMARK')).toBeVisible();
  await expectTerminal(term.getByText(/^\+\S.* TAILMARK/)).toBeVisible();
});
