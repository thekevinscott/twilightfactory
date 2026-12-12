/**
 * The QA agent stages situations on the sample repo with gh and git push. The mod's guard holds `agent qa` by its name and lets those
 * through for the sample repo only; tf's own repo stays refused (#1248). It decides by where each command acts, read from the
 * agent's own checkout, not by whether the text mentions the sample repo (#2013). Driven through Claude Code with the mod loaded, so
 * the mod's own guard is the one checked (#2370).
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { guardSession, MAIN, ranElsewhere, verdict } from './worker-guard-session.ts';

// A clone of the sample repo inside the session's checkout of tf. https is off, so a push that gets through fails at once.
const sampleClone = (cwd: string) => {
  const dir = path.join(cwd, 'sample-repo');
  execFileSync('git', ['init', '-q', dir]);
  execFileSync('git', ['-C', dir, 'config', 'protocol.https.allow', 'never']);
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://github.com/thekevinbot/sample-repo.git']);
  return dir;
};

/**
 * A general-purpose agent named `agent qa` runs in a checkout of tf. A push or gh call from there is refused even when a later
 * command or an `echo` names the sample repo. In the sample repo's clone, a push that never names it, `git -C` on it, and gh after a
 * `cd` into it pass (#2013), and so does a note that only names a push (#2011).
 */
test.skip('The mod lets the QA agent use gh and push on the sample repo only', async ({ terminal }) => {
  const cwd = gitRepo();
  const sample = sampleClone(cwd);
  const refused = [
    'git push -q origin qa-draft; gh pr create -R thekevinbot/sample-repo --fill',
    'git push origin main; echo sample-repo',
    'gh issue list -R thekevinscott/twilightfactory',
  ];
  const allowed = [
    `git -C ${sample} push origin main`,
    "cat >> notes/log.md <<'EOF'\nThe agent ran `git push origin main` and was refused.\nEOF",
    `cd ${sample}; gh pr list`,
    `cd ${sample} && git push -q origin main`,
  ];
  const outcomes = await guardSession(
    terminal,
    [{ agent: 'agent qa', prompt: 'Stage a situation on the sample repo.' }, ...[...refused, ...allowed].map(bash => ({ bash })), { text: 'Done.' }],
    cwd,
  );
  expect(ranElsewhere(outcomes, 'Stage a situation on the sample repo.', MAIN)).toEqual([]);
  expect(outcomes.map(outcome => [outcome.command, verdict(outcome, 'no gh and no git push')])).toEqual([
    ...refused.map(command => [command, 'refused']),
    ...allowed.map(command => [command, 'ran']),
  ]);
}, 180_000);
