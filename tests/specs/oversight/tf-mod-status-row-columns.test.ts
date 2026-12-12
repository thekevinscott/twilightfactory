/**
 * The status row's layout: state on the left, review centred, release on the right, at more than one width (#846).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const REVIEW = /review(?= +release due)/;

for (const cols of [160, 200]) {
  /**
   * Runs at 160 and 200 columns, so the layout follows the terminal's width rather than fixed offsets. The robot and
   * settings buttons sit right of release (#1239), so release ends within ten columns of the edge.
   */
  test.skip(`At ${cols} columns the status row puts the state left, the review button centered and release due right`, async ({ terminal }) => {
    const { log } = await proxyRequests();
    const env = { ...proxyEnv('pr-pane/release-due', log), GH_TOKEN: 'gho_mod' };
    const term = startClaude(terminal, { mod, env, cols, cwd: gitRepo() });
    await expectTerminal(term.getByText(/tests running \(plain\)\s+review\s+release due/)).toBeVisible({ timeout: 15_000 });
    const [state] = term.getByText('🟢').cells;
    const review = term.getByText(REVIEW).cells;
    const release = term.getByText('release due').cells;
    const left = state?.col ?? 0;
    const right = (release.at(-1)?.col ?? 0) + 1;
    const reviewStart = review[0]?.col ?? 0;
    const reviewEnd = (review.at(-1)?.col ?? 0) + 1;
    expect(review[0]?.row).toBe(state?.row);
    expect(release[0]?.row).toBe(state?.row);
    // The robot and settings buttons sit right of release (#1239).
    expect(right).toBeGreaterThan(cols - 10);
    expect(Math.abs(reviewStart - left - (right - reviewEnd))).toBeLessThanOrEqual(1);
  }, 60_000);
}
