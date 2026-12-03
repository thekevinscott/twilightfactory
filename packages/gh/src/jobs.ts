import type { Octokit } from "@octokit/rest";

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

export interface FailedJob {
  name: string;
  step: string;
  testsRan: boolean;
  error?: string | undefined;
}

const STEP_FAILED = new Set(["failure", "timed_out", "cancelled"]);

// A test step is one named for tests that the failure skipped; tf's tests.yml runs `just test` after setup.
const skippedTests = (steps: { name: string; conclusion: string | null }[], failedAt: number) =>
  steps.slice(failedAt + 1).some(step => step.conclusion === "skipped" && /\btest\b/i.test(step.name));

const TIMESTAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z /;
// biome-ignore lint/suspicious/noControlCharactersInRegex: strips ANSI colour codes from job logs.
const ANSI = /\x1b\[[0-9;]*m/g;
const ERROR_LINE = /^(?:##\[error\]|\w*Error:|error:|fatal:)/i;
const EXIT_CODE = "##[error]Process completed with exit code";

// The first error-looking line in the failed step's section, before GitHub's generic exit-code line.
const errorLine = (log: string, step: string): string | undefined => {
  const lines = log.split("\n").map(line => line.replace(TIMESTAMP, "").replace(ANSI, "").trim());
  const start = Math.max(0, lines.indexOf(`##[group]${step}`));
  const section = lines.slice(start);
  return section.find(line => ERROR_LINE.test(line) && !line.startsWith(EXIT_CODE))
    ?? section.find(line => line.startsWith(EXIT_CODE))?.replace("##[error]", "");
};

const jobLog = async (github: Octokit, repo: string, jobId: number): Promise<string> => {
  const { data } = await github.rest.actions.downloadJobLogsForWorkflowRun({ ...split(repo), job_id: jobId });
  return String(data);
};

// Every failed job of a run. Reads a job's log only when its tests never ran, for the line that says why.
export const failedJobs = async (github: Octokit, repo: string, runId: number): Promise<FailedJob[]> => {
  const { data } = await github.rest.actions.listJobsForWorkflowRun({ ...split(repo), run_id: runId, filter: "latest", per_page: 100 });
  const jobs = data.jobs.filter(job => job.conclusion !== null && STEP_FAILED.has(job.conclusion));
  return Promise.all(jobs.map(async job => {
    const steps = (job.steps ?? []).map(({ name, conclusion }) => ({ name, conclusion }));
    const failedAt = steps.findIndex(({ conclusion }) => conclusion !== null && STEP_FAILED.has(conclusion));
    const failedStep = steps[failedAt]?.name ?? "unknown";
    const failed: FailedJob = { name: job.name, step: failedStep, testsRan: true };
    if (failedAt < 0 || !skippedTests(steps, failedAt)) { return failed; }
    failed.testsRan = false;
    failed.error = await jobLog(github, repo, job.id).then(log => errorLine(log, failedStep), () => undefined);
    return failed;
  }));
};

export interface JobAnnotations {
  job: string;
  conclusion: string;
  annotations: string[];
}

// A failed job's annotations tell a test failure from a timeout, a cancel or a lost runner.
export const failedJobAnnotations = async (github: Octokit, repo: string, runId: number): Promise<JobAnnotations[]> => {
  const { data } = await github.rest.actions.listJobsForWorkflowRun({ ...split(repo), run_id: runId, filter: "latest", per_page: 100 });
  const jobs = data.jobs.filter(job => job.conclusion !== null && STEP_FAILED.has(job.conclusion));
  return Promise.all(jobs.map(async job => {
    const { data: annotations } = await github.rest.checks.listAnnotations({ ...split(repo), check_run_id: job.id, per_page: 100 });
    return { job: job.name, conclusion: job.conclusion ?? "", annotations: annotations.map(({ message }) => message ?? "").filter(Boolean) };
  }));
};
