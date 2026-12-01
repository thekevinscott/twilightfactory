import { expect, test } from "vitest";
import * as gh from "../src/index.js";

const repo = "owner/name";
const api = "https://api.github.com";

interface Request {
  method: string;
  url: string;
  body?: unknown;
}

// An Octokit client whose requests are recorded and answered in turn from `responses`.
const fakeSequence = (responses: [unknown, number][]) => {
  const requests: Request[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    const [response, status] = responses[requests.length] ?? [null, 500];
    requests.push({
      method: init.method ?? "GET",
      url,
      ...(init.body ? { body: JSON.parse(init.body as string) } : {}),
    });
    return new Response(status === 204 ? null : JSON.stringify(response), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  return { github: gh.client("token", { request: { fetch } }), requests };
};
const fake = (response: unknown, status = 200) => fakeSequence([[response, status]]);

const apiRun = (display_title: string, id = 1, conclusion: string | null = "success") => ({
  id,
  status: "completed",
  conclusion,
  created_at: "2026-11-24T10:00:00Z",
  head_sha: "abcdef0123",
  display_title,
  html_url: `https://github.com/${repo}/actions/runs/${id}`,
});
const run = (displayTitle: string, id = 1, conclusion = "success"): gh.Run => ({
  id,
  status: "completed",
  conclusion,
  createdAt: "2026-11-24T10:00:00Z",
  headSha: "abcdef0123",
  displayTitle,
  url: `https://github.com/${repo}/actions/runs/${id}`,
});
const cancelledJob = [{ jobs: [{ id: 20, conclusion: "cancelled" }] }, 200] as [unknown, number];
const annotations = (message: string) => [[{ message }, { message: "The operation was canceled." }], 200] as [unknown, number];
const timeout = annotations("The job has exceeded the maximum execution time of 30m0s");
const manualCancel = annotations("The run was canceled by @someone.");

const runsUrl = (perPage: number) =>
  `${api}/repos/owner/name/actions/workflows/${gh.WORKFLOW}/runs?branch=main&per_page=${perPage}`;

test("lastRun returns the newest run on main", async () => {
  const { github, requests } = fake({ workflow_runs: [apiRun("Tests (plain)")] });
  expect(await gh.lastRun(github, repo)).toEqual(run("Tests (plain)"));
  expect(requests).toEqual([{ method: "GET", url: runsUrl(100) }]);
});

test.for(["startup_failure", "skipped", "neutral"])("lastRun skips a %s run", async conclusion => {
  const { github } = fake({ workflow_runs: [apiRun("Tests (plain)", 2, conclusion), apiRun("Tests (plain)", 1, "failure")] });
  expect(await gh.lastRun(github, repo)).toEqual(run("Tests (plain)", 1, "failure"));
});

test("lastRun skips a run cancelled by hand", async () => {
  const { github, requests } = fakeSequence([
    [{ workflow_runs: [apiRun("Tests (plain)", 2, "cancelled"), apiRun("Tests (plain)", 1, "failure")] }, 200],
    cancelledJob,
    manualCancel,
  ]);
  expect(await gh.lastRun(github, repo)).toEqual(run("Tests (plain)", 1, "failure"));
  expect(requests.slice(1)).toEqual([
    { method: "GET", url: `${api}/repos/owner/name/actions/runs/2/jobs?per_page=100` },
    { method: "GET", url: `${api}/repos/owner/name/check-runs/20/annotations?per_page=100` },
  ]);
});

test("lastRun reads a run cancelled by a job timeout as timed_out", async () => {
  const { github } = fakeSequence([
    [{ workflow_runs: [apiRun("Tests (plain)", 2, "cancelled"), apiRun("Tests (plain)", 1)] }, 200],
    cancelledJob,
    timeout,
  ]);
  expect(await gh.lastRun(github, repo)).toEqual(run("Tests (plain)", 2, "timed_out"));
});

test("lastRun returns a timed_out run", async () => {
  const { github } = fake({ workflow_runs: [apiRun("Tests (plain)", 2, "timed_out"), apiRun("Tests (plain)", 1)] });
  expect(await gh.lastRun(github, repo)).toEqual(run("Tests (plain)", 2, "timed_out"));
});

test("lastRun returns null when there are no runs", async () => {
  const { github } = fake({ workflow_runs: [] });
  expect(await gh.lastRun(github, repo)).toBeNull();
});

test("lastRun reports a run in progress with an empty conclusion", async () => {
  const { github } = fake({ workflow_runs: [{ ...apiRun("Tests (plain)", 1, null), status: "in_progress" }] });
  expect(await gh.lastRun(github, repo)).toEqual({ ...run("Tests (plain)", 1, ""), status: "in_progress" });
});

test("recentRuns reads a run cancelled by a job timeout as timed_out", async () => {
  const { github } = fakeSequence([
    [{ workflow_runs: [apiRun("Tests (plain)", 3, "cancelled"), apiRun("Tests (plain)", 2, "cancelled"), apiRun("Tests (plain)", 1)] }, 200],
    cancelledJob,
    timeout,
    cancelledJob,
    manualCancel,
  ]);
  expect(await gh.recentRuns(github, repo)).toEqual([
    run("Tests (plain)", 3, "timed_out"),
    run("Tests (plain)", 2, "cancelled"),
    run("Tests (plain)", 1),
  ]);
});

test("lastMeasuredRun skips plain runs", async () => {
  const { github, requests } = fake({
    workflow_runs: [apiRun("Tests (plain)", 3), apiRun("Tests (measured)", 2), apiRun("Tests (measured)", 1)],
  });
  expect(await gh.lastMeasuredRun(github, repo)).toEqual(run("Tests (measured)", 2));
  expect(requests).toEqual([{ method: "GET", url: runsUrl(100) }]);
});

test("lastMeasuredRun skips a measured run cancelled by hand", async () => {
  const { github } = fakeSequence([
    [{ workflow_runs: [apiRun("Tests (measured)", 2, "cancelled"), apiRun("Tests (measured)", 1)] }, 200],
    cancelledJob,
    manualCancel,
  ]);
  expect(await gh.lastMeasuredRun(github, repo)).toEqual(run("Tests (measured)", 1));
});

test("lastMeasuredRun returns null when no measured run is in the list", async () => {
  const { github } = fake({ workflow_runs: [apiRun("Tests (plain)")] });
  expect(await gh.lastMeasuredRun(github, repo)).toBeNull();
});

test("head returns the sha of the default branch", async () => {
  const { github, requests } = fake({ sha: "abcdef0123" });
  expect(await gh.head(github, repo)).toBe("abcdef0123");
  expect(requests).toEqual([{ method: "GET", url: `${api}/repos/owner/name/commits/HEAD` }]);
});

test.for([
  ["an open red issue", [{ number: 4 }], true],
  ["no open red issue", [], false],
  ["only a pull request labelled red", [{ number: 5, pull_request: {} }], false],
] as const)("openRedIssue with %s is %s", async ([, issues, expected]) => {
  const { github, requests } = fake(issues);
  expect(await gh.openRedIssue(github, repo)).toBe(expected);
  expect(requests).toEqual([
    { method: "GET", url: `${api}/repos/owner/name/issues?labels=${gh.RED_LABEL}&state=open&per_page=100` },
  ]);
});

test.for(["plain", "measured"] as const)("startRun starts a %s run on main", async kind => {
  const { github, requests } = fake(null, 204);
  await gh.startRun(github, repo, kind);
  expect(requests).toEqual([
    {
      method: "POST",
      url: `${api}/repos/owner/name/actions/workflows/${gh.WORKFLOW}/dispatches`,
      body: { ref: "main", inputs: { kind } },
    },
  ]);
});

test("fileIssue opens a red issue pointing at the run", async () => {
  const { github, requests } = fake({ number: 9 }, 201);
  await gh.fileIssue(github, repo, run("Tests (plain)", 7, "failure"));
  expect(requests).toEqual([
    {
      method: "POST",
      url: `${api}/repos/owner/name/issues`,
      body: {
        labels: [gh.RED_LABEL],
        title: "main is red at abcdef0",
        body: `Tests (plain) failed: https://github.com/${repo}/actions/runs/7`,
      },
    },
  ]);
});

test("an API error rejects", async () => {
  const { github } = fake({ message: "Bad credentials" }, 401);
  await expect(gh.lastRun(github, repo)).rejects.toThrow("Bad credentials");
});

const dispatch = (kind: gh.Kind) => ({
  method: "POST",
  url: `${api}/repos/owner/name/actions/workflows/${gh.WORKFLOW}/dispatches`,
  body: { ref: "main", inputs: { kind } },
});

test.for([
  ["a measured run", "measured"],
  ["a plain run", "plain"],
] as const)("confirmFix after %s went red starts a %s run", async ([, kind]) => {
  const { github, requests } = fakeSequence([
    [{ workflow_runs: [{ ...apiRun("Tests (plain)", 3, null), status: "in_progress" }, apiRun(`Tests (${kind})`, 2, "failure"), apiRun("Tests (measured)", 1)] }, 200],
    [null, 204],
  ]);
  expect(await gh.confirmFix(github, repo)).toBe(kind);
  expect(requests).toEqual([{ method: "GET", url: runsUrl(100) }, dispatch(kind)]);
});

test.for(["startup_failure", "skipped"])("confirmFix skips a %s run", async conclusion => {
  const { github, requests } = fakeSequence([
    [{ workflow_runs: [apiRun("Tests (measured)", 2, conclusion), apiRun("Tests (plain)", 1, "failure")] }, 200],
    [null, 204],
  ]);
  expect(await gh.confirmFix(github, repo)).toBe("plain");
  expect(requests[1]).toEqual(dispatch("plain"));
});

test("confirmFix skips a run cancelled by hand", async () => {
  const { github, requests } = fakeSequence([
    [{ workflow_runs: [apiRun("Tests (measured)", 2, "cancelled"), apiRun("Tests (plain)", 1, "failure")] }, 200],
    cancelledJob,
    manualCancel,
    [null, 204],
  ]);
  expect(await gh.confirmFix(github, repo)).toBe("plain");
  expect(requests.at(-1)).toEqual(dispatch("plain"));
});

test("confirmFix treats a run cancelled by a job timeout as red", async () => {
  const { github, requests } = fakeSequence([
    [{ workflow_runs: [apiRun("Tests (measured)", 2, "cancelled"), apiRun("Tests (plain)", 1, "failure")] }, 200],
    cancelledJob,
    timeout,
    [null, 204],
  ]);
  expect(await gh.confirmFix(github, repo)).toBe("measured");
  expect(requests.at(-1)).toEqual(dispatch("measured"));
});

test("confirmFix skips a run still in progress", async () => {
  const { github } = fake({ workflow_runs: [{ ...apiRun("Tests (measured)", 2, null), status: "in_progress" }, apiRun("Tests (plain)")] });
  await expect(gh.confirmFix(github, repo)).rejects.toThrow("no red run");
});

test("confirmFix with no red run starts nothing", async () => {
  const { github, requests } = fake({ workflow_runs: [apiRun("Tests (plain)")] });
  await expect(gh.confirmFix(github, repo)).rejects.toThrow("no red run");
  expect(requests).toHaveLength(1);
});
