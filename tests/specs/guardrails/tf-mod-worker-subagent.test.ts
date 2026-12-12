/**
 * A subagent started by a tf agent gets the same refusals from the mod's guard, and runs no tests: only the fixer does (#1645). The
 * guard knows a subagent only by its parent chain, so the chain is real here: Claude Code with the mod loaded, and a fake model
 * whose agents each start the next and wait on it (#2370).
 */
import { test } from 'curtaincall/vitest';
import { describe, expect } from 'vitest';
import { guardSession, MAIN, type Outcome, ranElsewhere, verdict } from './worker-guard-session.ts';

const ghAndPush = ['gh pr list', 'git push origin issue-91'];

// Any form of the test command, plain or wrapped in another shell, eval or env (#2083).
const testRuns = [
  'just test',
  'just test -t "It shows help"',
  'pnpm vitest run',
  'SUITE=budget just test',
  'bash -c "just test"',
  "sh -c 'cd sub && pnpm vitest run'",
  'eval "just test -t x"',
  "bash <<'EOF'\njust test\nEOF",
  'env CI=1 just test',
];

// Text that only names a test run.
const testText = ['echo "just test"', "cat > run.sh <<'EOF'\njust test\nEOF", 'bash -c "echo \'just test\'"'];

const NO_GH = 'no gh and no git push';

// A test run is refused as the fixer's job; gh and push as tf's.
const judged = (outcome: Outcome) => [outcome.command, verdict(outcome, testRuns.includes(outcome.command) ? 'fixer' : NO_GH)];

/** The issue agent `issue #91` starts a general-purpose `helper`, which starts an Explore agent: two levels below the tf agent. */
describe.skip('A subagent of an issue agent', () => {
  /**
   * The issue agent runs its one red spec itself. Its helper may not run gh, push or any test run, however wrapped, but may write
   * text that names one; the Explore agent under the helper may not run gh or push either. Subagents run specs on Actions with
   * `tf test`, not on this box, which has run out of memory before (#1645, #2083).
   */
  test("is held to the issue agent's refusals at any depth, and runs no tests", async ({ terminal }) => {
    const outcomes = await guardSession(terminal, [
      { agent: 'issue #91', prompt: 'Work on issue #91.' },
      { bash: 'just test -t "It shows help"' },
      { agent: 'helper', prompt: 'Help with issue #91.' },
      ...[...ghAndPush, ...testRuns, ...testText].map(bash => ({ bash })),
      { agent: 'look around', prompt: 'Look around for the helper.', type: 'Explore' },
      ...ghAndPush.map(bash => ({ bash })),
      { text: 'Done.' },
    ]);
    const helperRuns = ghAndPush.length + testRuns.length + testText.length;
    const helper = outcomes.slice(1, 1 + helperRuns);
    const explore = outcomes.slice(1 + helperRuns);
    expect(ranElsewhere(outcomes.slice(0, 1), 'Work on issue #91.', MAIN)).toEqual([]);
    expect(ranElsewhere(helper, 'Help with issue #91.', 'Work on issue #91.')).toEqual([]);
    expect(ranElsewhere(explore, 'Look around for the helper.', 'Help with issue #91.')).toEqual([]);
    expect(outcomes.map(judged)).toEqual([
      ['just test -t "It shows help"', 'ran'],
      ...[...ghAndPush, ...testRuns].map(command => [command, 'refused']),
      ...testText.map(command => [command, 'ran']),
      ...ghAndPush.map(command => [command, 'refused']),
    ]);
  }, 180_000);
});

/** Agents outside tf, such as the main session's own `research` agent and its subagents, keep gh and tests (#1645). */
describe.skip("A subagent of the main session's own agent", () => {
  /** The main session starts `research`, which starts `helper`; the helper's gh and test run pass the guard. */
  test('runs gh and tests', async ({ terminal }) => {
    const outcomes = await guardSession(terminal, [
      { agent: 'research', prompt: 'Research the repo.' },
      { agent: 'helper', prompt: 'Help the research.' },
      { bash: 'gh pr list' },
      { bash: 'just test' },
      { text: 'Done.' },
    ]);
    expect(ranElsewhere(outcomes, 'Help the research.', 'Research the repo.')).toEqual([]);
    expect(outcomes.map(judged)).toEqual([
      ['gh pr list', 'ran'],
      ['just test', 'ran'],
    ]);
  }, 180_000);
});
