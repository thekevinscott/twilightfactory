import * as gh from "twilight-gh";
import { type NewTest, type TestGroup, testsByPullRequest, testTree } from "./new-tests.js";
import type { Section } from "./review-tree.js";

const LINK = /^(?:fixes|closes|resolves|refs)\s+#\d+\b/i;

// The PR's own one- or two-sentence pitch: its first paragraph that is more than Fixes/Refs lines.
export const summaryOf = (body: string): string | undefined =>
  body
    .split(/\n\s*\n/)
    .map(paragraph => paragraph.trim())
    .find(paragraph => paragraph.split("\n").some(line => line.trim() && !LINK.test(line.trim())))
    ?.replace(/\s+/g, " ");

const count = (tests: NewTest[]) => (tests.length === 1 ? "1 test" : `${tests.length} tests`);

const header = ({ pullRequest, tests }: TestGroup, detail: gh.PullRequestDetail | undefined) => {
  if (pullRequest === undefined) { return `No pull request · ${count(tests)}`; }
  const issues = detail?.closes.map(issue => `#${issue}`).join(", ");
  const title = [`#${pullRequest}`, detail?.title].filter(Boolean).join(" ");
  return [title, issues && `Fixes ${issues}`, count(tests)].filter(Boolean).join(" · ");
};

export interface Grouped {
  tests: NewTest[];
  sections: Section[];
  // Set when the pull requests' titles could not be fetched; the groups still show by number.
  problem: string | undefined;
}

export const groupedTests = async (
  cwd: string,
  from: string,
  to: string,
  github: () => Promise<ReturnType<typeof gh.client>>,
  repo: () => Promise<string>,
): Promise<Grouped> => {
  const groups = await testsByPullRequest(cwd, from, to);
  const numbers = groups.flatMap(({ pullRequest }) => (pullRequest === undefined ? [] : [pullRequest]));
  let details: gh.PullRequestDetail[] = [];
  let problem: string | undefined;
  try {
    details = numbers.length > 0 ? await gh.pullRequestDetails(await github(), await repo(), numbers) : [];
  } catch (error) {
    problem = `Pull request titles unavailable: ${error instanceof Error ? error.message : String(error)}`;
  }
  const sections: Section[] = [];
  let start = 0;
  for (const group of groups) {
    const detail = details.find(({ number }) => number === group.pullRequest);
    sections.push({ header: header(group, detail), summary: summaryOf(detail?.body ?? ""), tree: testTree(group.tests, start) });
    start += group.tests.length;
  }
  return { tests: groups.flatMap(({ tests }) => tests), sections, problem };
};
