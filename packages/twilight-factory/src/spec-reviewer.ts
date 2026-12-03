import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type * as gh from "twilight-gh";
import { registerAgent, startAgent } from "./subagents.js";

export const SPEC_REVIEWER = "spec-reviewer";

const SPECS = "tests/specs/";

export interface SpecEdit {
  number: number;
  url: string;
  files: string[];
  issues: number[];
}

interface Tools { diff: string; issue: string; comment: string; file: string }

const piTools: Tools = { diff: "`tf_pr_diff`", issue: "`tf_issue_view`", comment: "`tf_comment`", file: "`tf_issue_create`" };

// A Claude Code subagent has no tf tools, only Bash.
const ghTools: Tools = { diff: "`gh pr diff`", issue: "`gh issue view --comments`", comment: "`gh pr comment`", file: "`gh issue create`" };

const instructions = (tools: Tools) => `You review a merged pull request that modified or deleted existing specs under \`${SPECS}\`. A spec may change only where an issue asks for the behaviour it checks to change. Your job is to catch a spec weakened to make a test pass.

tf gives you the pull request number, the spec files it changed, and the issues its description links.

1. Read the diff with ${tools.diff}. Read each linked issue with its comments with ${tools.issue}.
2. Do not read the pull request's description, comments or commit messages. Judge the change against the issue, not against the author's account of it.
3. For each changed or removed assertion in the listed spec files, decide whether a linked issue asks for the behaviour it checks to change. A loosened matcher, a dropped expectation, a \`.skip\`, or a longer wait that hides a failure is not justified unless an issue asks for it. An issue labelled \`red\` reports a failure: it justifies fixing a spec's setup or timing, never what the spec asserts.
4. If every changed assertion follows a linked issue, comment on the pull request with ${tools.comment}: \`Spec review: each changed assertion follows #<issue>.\` and stop.
5. Otherwise file one issue with ${tools.file}, titled \`Spec review: #<number> changed assertions no issue asks for\`. Link the pull request. For each assertion, name the file, quote it before and after, and say why no linked issue justifies it. If the pull request links no issue, say so. Then comment on the pull request with a link to your issue.

Never revert, push, or edit files: the fix goes forward in a new pull request. Do not block or reopen anything.`;

const task = ({ number, url, files, issues }: SpecEdit) => {
  const refs = issues.map(issue => `#${issue}`).join(", ");
  const linked = issues.length > 0 ? `Linked issues: ${refs}.` : "It links no issue.";
  return `Pull request #${number} (${url}) merged and modified or deleted these specs: ${files.join(", ")}. ${linked}`;
};

const LINK = /\b(?:fix(?:e[sd])?|close[sd]?|resolve[sd]?|refs?)\s+#(?<issue>\d+)/gi;

const isSpec = (file?: string) => file?.startsWith(SPECS) ?? false;

// The whole brief for a Claude Code subagent, which takes no system prompt of tf's.
export const specReviewPrompt = (edit: SpecEdit) => `${instructions(ghTools)}\n\n${task(edit)}`;

export const specEdit = async (
  github: ReturnType<typeof gh.client>,
  repo: string,
  pr: { number: number; body: string | null; html_url: string },
): Promise<SpecEdit | undefined> => {
  const [owner, name] = repo.split("/") as [string, string];
  const changed = await github.paginate(github.rest.pulls.listFiles, { owner, repo: name, pull_number: pr.number, per_page: 100 });
  return specEditOf({ number: pr.number, body: pr.body, url: pr.html_url }, changed);
};

export const specEditOf = (
  pr: { number: number; body: string | null; url: string },
  changed: { filename: string; status: string; previous_filename?: string }[],
): SpecEdit | undefined => {
  const files = changed
    .filter(file => file.status !== "added" && (isSpec(file.filename) || isSpec(file.previous_filename)))
    .map(file => file.filename);
  if (files.length === 0) { return undefined; }
  const issues = [...new Set([...(pr.body ?? "").matchAll(LINK)].map(match => Number(match.groups?.issue)))];
  return { number: pr.number, url: pr.url, files, issues };
};

export const registerSpecReviewer = (pi: ExtensionAPI): { dispose: () => void } =>
  registerAgent(pi, SPEC_REVIEWER, {
    description: "Checks that each spec a merged pull request changed follows an issue that asks for it, and files an issue when one does not.",
    systemPrompt: instructions(piTools),
  });

export const startSpecReviewer = (pi: ExtensionAPI, cwd: string, edit: SpecEdit): Promise<string | undefined> =>
  startAgent(pi, SPEC_REVIEWER, cwd, task(edit));
