import path from 'node:path';
import * as gh from 'twilight-gh';
import { issueBranch } from './agent-worktree.js';
import type { GitHub } from './implementors/action.js';
import { ISSUE_STATE_FILE } from './implementors/issue.js';
import { REINSTALL } from './pull-request-agent.js';

// The tf-worker agent has no GitHub access (packages/twilight-factory/mod/worker/tf-worker.md), so its task carries the issue and its comments.
export const issueAgentPrompt = async (github: GitHub, repo: string, issue: number) => {
  const data = await gh.issueThread(github, repo, issue);
  const thread = (list: gh.ThreadComment[]) => list.map(({ body, createdAt }) => [`--- ${createdAt}`, body].join('\n')).join('\n\n') || '(none)';
  // A fresh attempt after Kevin closed a PR unmerged starts from what he said there (#1115).
  const rejected = data.rejected.map(pr => [`--- ${pr.url}`, '', 'Its comments, oldest first:', '', thread(pr.comments)].join('\n'));
  const rejections =
    rejected.length === 0
      ? []
      : [
          '',
          'These pull requests for the issue were closed without merging. Their commits are not on your branch and must not come back; take what was said on them into account:',
          '',
          ...rejected,
        ];
  return [
    `Work on issue #${issue}: ${data.title} (https://github.com/${repo}/issues/${issue})`,
    '',
    `You are in the issue's worktree, on branch \`${issueBranch(issue)}\`. Commit your work there; tf pushes it and opens the pull request.`,
    `If \`origin/${issueBranch(issue)}\` exists, run \`git fetch origin\` and merge it in first: \`git merge origin/${issueBranch(issue)}\`. Resolve any conflict so both sides keep their changes. ${REINSTALL}`,
    `Nobody will answer a question. When you hit one, decide yourself: pick the simplest choice that fits, and commit. Flag the decision with a \`.tf/review/{hash}/comment.toml\` file from AGENTS.md (\`level\` 0 most important to 4 least), committed with the change. Write each flag's \`comment\` for Kevin as the Flags section of AGENTS.md says, in labeled \`Changed:\`, \`Why:\`, \`Risk:\` and \`Check:\` parts: what tf now does differently, why, why it is flagged and what he should check, in plain words with no state or input names. Set \`source = "issue #${issue}"\` and \`created\` to the time you write it.`,
    'tf never posts on the issue for you. When there is nothing to change, commit only a review file that says why, with `target = "pr"`; its pull request closes the issue when it merges.',
    `If the issue can't be done until another lands, write the other issue as \`#N\`, one per line if several, to \`${path.join(path.dirname(ISSUE_STATE_FILE), 'blocked-by.md')}\` and finish without committing; when no issue covers it yet, write a title line and a body there instead, and tf files it. tf links it as blocking this issue, keeps this one open and starts a new agent once nothing blocks it.`,
    'Finish with commits or a blocker: an agent that ends with neither is started again.',
    "Give your first commit message a body of one or two plain sentences on what changed and why, without restating the title. tf opens the pull request's body with it.",
    "Decisions: before you finish, check your change against Kevin's decisions: the issue, the AGENTS.md rules and the machine READMEs. Your hand-back and your first commit's body, before `Red:`, each need a `Decisions:` section that names every decision the change touches and says whether it keeps or overrides it. An override needs a review file at `level = 0` that says which decision it overrides. When it touches none, write `None`.",
    "Red/green: your first commit holds only the new or changed spec. Run only that spec, watch it fail on its assertion (not a setup or import error), and end that commit's body with a `Red:` section that names the spec and quotes the failure. Commit the fix after it, and don't run the spec again: the train's run is the green check. For work with no behaviour to test, say why in one line under `Red:` instead. For any other spec you run, prefer `tf test`, which runs it on GitHub Actions with the same args, to a local run.",
    // A fixer's worktree starts from the commit main failed on, and stays there (#2464).
    ...(data.red
      ? [
          "This issue is main's failing tests run. Your branch starts from the commit that run tested; don't merge newer main in unless your fix conflicts with it. Fix the failures below forward; the failing specs are your red check, so say so under `Red:`.",
        ]
      : []),
    '',
    'The issue:',
    '',
    data.body,
    '',
    'Its comments, oldest first:',
    '',
    thread(data.comments),
    ...rejections,
  ].join('\n');
};
