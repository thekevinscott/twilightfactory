import { expect, test } from "vitest";
import * as gh from "../src/index.js";

const repo = "owner/name";
const api = "https://api.github.com";

const apiIssue = (number: number, closed_at: string | null = null, pull = false) => ({
  number,
  title: `title ${number}`,
  html_url: `https://github.com/${repo}/issues/${number}`,
  state: closed_at === null ? "open" : "closed",
  closed_at,
  labels: [] as unknown[],
  ...(pull ? { pull_request: { url: `${api}/repos/${repo}/pulls/${number}` } } : {}),
});
const statusOf = (number: number, state: gh.IssueStatus["state"]): gh.IssueStatus => ({
  number,
  title: `title ${number}`,
  url: `https://github.com/${repo}/issues/${number}`,
  state,
});

// Answers by the `state` query parameter, so the order the two requests go out in doesn't matter.
const fakeIssues = (open: unknown[], closed: unknown[]) => {
  const requests: string[] = [];
  const fetch = async (url: string) => {
    requests.push(url);
    const body = new URL(url).searchParams.get("state") === "open" ? open : closed;
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { github: gh.client("token", { request: { fetch } }), requests };
};

test("recentIssues lists every open issue, then the 5 most recently closed, leaving out pull requests", async () => {
  const day = (n: number) => `2026-11-${String(n).padStart(2, "0")}T00:00:00Z`;
  // Sorted by last update, which is not the order they closed in. 11 and 16 are pull requests.
  const closed = [
    apiIssue(10, day(10)),
    apiIssue(11, day(20), true),
    apiIssue(12, day(12)),
    apiIssue(13, day(13)),
    apiIssue(14, day(1)),
    apiIssue(15, day(15)),
    apiIssue(16, day(16), true),
    apiIssue(17, day(9)),
  ];
  const { github, requests } = fakeIssues([apiIssue(1), apiIssue(2, null, true), apiIssue(3)], closed);
  expect(await gh.recentIssues(github, repo)).toEqual([
    statusOf(1, "open"),
    statusOf(3, "open"),
    statusOf(15, "closed"),
    statusOf(13, "closed"),
    statusOf(12, "closed"),
    statusOf(10, "closed"),
    statusOf(17, "closed"),
  ]);
  expect(requests.sort()).toEqual([
    `${api}/repos/${repo}/issues?state=closed&sort=updated&direction=desc&per_page=100`,
    `${api}/repos/${repo}/issues?state=open&per_page=100`,
  ]);
});

test("recentIssues leaves out issues labeled icebox, and still shows 5 closed", async () => {
  const day = (n: number) => `2026-11-${String(n).padStart(2, "0")}T00:00:00Z`;
  const iced = (issue: ReturnType<typeof apiIssue>, label: unknown = { name: "icebox" }) => ({
    ...issue,
    labels: [{ name: "bug" }, label],
  });
  const open = [apiIssue(1), iced(apiIssue(2)), iced(apiIssue(3), "icebox"), { ...apiIssue(4), labels: [{ name: "bug" }] }];
  const closed = [
    apiIssue(10, day(10)),
    iced(apiIssue(11, day(20))),
    apiIssue(12, day(12)),
    apiIssue(13, day(13)),
    apiIssue(14, day(1)),
    apiIssue(15, day(15)),
  ];
  const { github } = fakeIssues(open, closed);
  expect(await gh.recentIssues(github, repo)).toEqual([
    statusOf(1, "open"),
    statusOf(4, "open"),
    statusOf(15, "closed"),
    statusOf(13, "closed"),
    statusOf(12, "closed"),
    statusOf(10, "closed"),
    statusOf(14, "closed"),
  ]);
});

test("recentIssues is empty when the repo has no issues", async () => {
  const { github } = fakeIssues([], []);
  expect(await gh.recentIssues(github, repo)).toEqual([]);
});
