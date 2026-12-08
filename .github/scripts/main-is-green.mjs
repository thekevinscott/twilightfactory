// The "Main is green" gate. A pull request labeled run-ci passes or fails with its own
// tests.yml run on its head; any other pull request passes or fails with main.
// With `merge = "train"`, run-ci means nothing: every pull request passes or fails with main (#1737).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const RUN_CI_LABEL = 'run-ci';
const WORKFLOW = 'tests.yml';
// GitHub reports a job that hit `timeout-minutes` as cancelled, same as a manual cancel; only this annotation tells them apart.
const TIMEOUT_ANNOTATION = 'The job has exceeded the maximum execution time';

// Same rule as packages/gh: only a failure or a job timeout is red, and runs that never finished testing are skipped.
const isRed = run => run.conclusion === 'failure' || run.conclusion === 'timed_out';

export const lastTestedRun = async (runs, hitTimeout) => {
  for (const listed of runs) {
    const run = listed.conclusion === 'cancelled' && (await hitTimeout(listed.id)) ? { ...listed, conclusion: 'timed_out' } : listed;
    if (run.conclusion === 'success' || isRed(run)) { return run; }
  }
  return null;
};

// The fix for the last red main: the most recently merged pull request labeled run-ci (#498).
export const latestFix = pulls =>
  pulls
    .filter(pull => pull.merged_at && pull.labels.some(label => label.name === RUN_CI_LABEL))
    .sort((a, b) => b.merged_at.localeCompare(a.merged_at))[0] ?? null;

// tests.yml jobs with continue-on-error: their failure doesn't fail the run.
const NOT_GATES = new Set(['median', 'recheck-run-ci']);
const SHARD = /^tests \((?<shard>\d+)\/\d+\)$/;
const failed = conclusion => conclusion === 'failure' || conclusion === 'timed_out' || conclusion === 'cancelled';

// What a run failed: each failed test as `file > name`, a file that failed with no failed test by its file,
// and each other failed job by its name. Null when a failed shard left no failure to compare.
// `reports` maps a shard number to its vitest JSON report.
export const runFailures = (jobs, reports) => {
  const failures = [];
  for (const job of jobs) {
    if (!failed(job.conclusion) || NOT_GATES.has(job.name)) { continue; }
    const shard = SHARD.exec(job.name)?.groups.shard;
    if (shard === undefined) {
      failures.push(job.name);
      continue;
    }
    const files = (reports[shard]?.testResults ?? []).filter(file => file.status === 'failed');
    if (files.length === 0) { return null; }
    for (const file of files) {
      const tests = file.assertionResults.filter(test => test.status === 'failed');
      failures.push(...(tests.length === 0 ? [file.name] : tests.map(test => `${file.name} > ${test.fullName}`)));
    }
  }
  return failures;
};

export const newFailures = (own, onMain) => (own === null || onMain === null ? null : own.filter(failure => !onMain.includes(failure)));

const decideRunCi = (ownRun, mainRun, beyondMain) => {
  if (ownRun === null) {
    return { pass: false, dispatch: true, message: `${RUN_CI_LABEL}: no ${WORKFLOW} run on this head; dispatched one, waiting on it` };
  }
  if (ownRun.status !== 'completed') {
    return { pass: false, dispatch: false, message: `${RUN_CI_LABEL}: waiting on ${ownRun.html_url}` };
  }
  if (ownRun.conclusion === 'success') {
    return { pass: true, dispatch: false, message: `${RUN_CI_LABEL}: this head is green: ${ownRun.html_url}` };
  }
  if (mainRun !== null && isRed(mainRun) && beyondMain?.length === 0) {
    return {
      pass: true,
      dispatch: false,
      message: `${RUN_CI_LABEL}: this head fails only what main fails: ${ownRun.html_url}, main ${mainRun.html_url}`,
    };
  }
  const beyond = beyondMain?.length ? `; beyond main: ${beyondMain.slice(0, 5).join(', ')}` : '';
  return { pass: false, dispatch: false, message: `${RUN_CI_LABEL}: this head is red (${ownRun.conclusion}): ${ownRun.html_url}${beyond}` };
};

// `fix` is the latest fix pull request and its own tests.yml run, given only when main's head is that pull request's code
// and main has not run on it since: its green run already tested main's code, so main counts as green (#498).
// `newFailures` is what the run on the head failed beyond main's last run, or null when that is unknown (#1048).
export const decide = ({ train = false, optedIn: labeled, ownRun = null, mainRun = null, fix = null, newFailures: beyondMain = null }) => {
  const optedIn = labeled && !train;
  if (optedIn) { return decideRunCi(ownRun, mainRun, beyondMain); }
  if (mainRun === null || !isRed(mainRun)) {
    return { pass: true, dispatch: false, message: 'main is green' };
  }
  if (fix?.run?.status === 'completed' && fix.run.conclusion === 'success') {
    return { pass: true, dispatch: false, message: `main's code passed in fix #${fix.number}: ${fix.run.html_url}` };
  }
  return { pass: false, dispatch: false, message: `main is red (${mainRun.conclusion}): ${mainRun.html_url}` };
};

// The top-level `merge` key of .twilightfactory.toml, "merge" when unset. The gate runs with no dependencies installed,
// so it reads that one key by line instead of with a TOML parser.
export const mergeSetting = toml => {
  for (const line of toml.split('\n')) {
    if (/^\s*\[/.test(line)) { break; }
    const value = /^\s*merge\s*=\s*"(?<value>[^"]*)"/.exec(line)?.groups.value;
    if (value !== undefined) { return value; }
  }
  return 'merge';
};

const main = async () => {
  const { GH_TOKEN, REPO, PR, HEAD_SHA, HEAD_REF } = process.env;
  const api = async (path, init = {}) => {
    const response = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${GH_TOKEN}`, accept: 'application/vnd.github+json' },
    });
    if (!response.ok) { throw new Error(`${init.method ?? 'GET'} ${path}: ${response.status} ${await response.text()}`); }
    return response.status === 204 ? null : response.json();
  };

  const workflow = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}`, {
    headers: { authorization: `Bearer ${GH_TOKEN}` },
  });
  if (workflow.status === 404) {
    console.log(`No ${WORKFLOW} in ${REPO}.`);
    return;
  }

  // Read the labels fresh: a re-run replays the original event payload.
  const labels = await api(`/issues/${PR}/labels`);
  const config = '.twilightfactory.toml';
  const train = existsSync(config) && mergeSetting(readFileSync(config, 'utf8')) === 'train';
  const optedIn = !train && labels.some(label => label.name === RUN_CI_LABEL);
  const runs = async query => (await api(`/actions/workflows/${WORKFLOW}/runs?${query}`)).workflow_runs;
  const hitTimeout = async runId => {
    const { jobs } = await api(`/actions/runs/${runId}/jobs?per_page=100`);
    for (const job of jobs) {
      if (job.conclusion !== 'cancelled') { continue; }
      const annotations = await api(`/check-runs/${job.id}/annotations?per_page=100`);
      if (annotations.some(annotation => annotation.message?.startsWith(TIMEOUT_ANNOTATION))) { return true; }
    }
    return false;
  };
  // The latest fix pull request, when main's head is its code and main has not run on that head yet.
  const fixOnHead = async mainRun => {
    const fix = latestFix(await api('/pulls?state=closed&sort=updated&direction=desc&per_page=100'));
    if (fix === null) { return null; }
    const head = await api('/commits/main');
    if (head.sha === mainRun.head_sha) { return null; }
    const fixTree = (await api(`/git/commits/${fix.head.sha}`)).tree.sha;
    if (fixTree !== head.commit.tree.sha) { return null; }
    return { number: fix.number, run: (await runs(`head_sha=${fix.head.sha}&per_page=1`))[0] ?? null };
  };
  // biome-ignore lint/security/noSecrets: a query string, not a secret
  const lastMainRun = async () => lastTestedRun(await runs('branch=main&status=completed&per_page=100'), hitTimeout);
  const decideMain = async () => {
    const mainRun = await lastMainRun();
    return decide({ optedIn, mainRun, fix: mainRun !== null && isRed(mainRun) ? await fixOnHead(mainRun) : null });
  };
  const failuresOf = async runId => {
    const { jobs } = await api(`/actions/runs/${runId}/jobs?per_page=100`);
    const dir = mkdtempSync(join(tmpdir(), `run-${runId}-`));
    try {
      execFileSync('gh', ['run', 'download', String(runId), '--repo', REPO, '--pattern', 'test-results-*', '--dir', dir], { stdio: 'inherit' });
    } catch {
      // No reports: a failed shard then counts as unknown.
    }
    const reports = {};
    for (const job of jobs) {
      const shard = SHARD.exec(job.name)?.groups.shard;
      const path = join(dir, `test-results-${shard}`, `shard-${shard}.json`);
      if (shard !== undefined && existsSync(path)) { reports[shard] = JSON.parse(readFileSync(path, 'utf8')); }
    }
    return runFailures(jobs, reports);
  };
  const decideOwn = async () => {
    const ownRun = (await runs(`head_sha=${HEAD_SHA}&per_page=1`))[0] ?? null;
    if (ownRun?.status !== 'completed' || ownRun.conclusion === 'success') { return decide({ optedIn, ownRun }); }
    const mainRun = await lastMainRun();
    if (mainRun === null || !isRed(mainRun)) { return decide({ optedIn, ownRun, mainRun }); }
    return decide({ optedIn, ownRun, mainRun, newFailures: newFailures(await failuresOf(ownRun.id), await failuresOf(mainRun.id)) });
  };
  const result = optedIn ? await decideOwn() : await decideMain();

  if (result.dispatch) {
    await api(`/actions/workflows/${WORKFLOW}/dispatches`, {
      method: 'POST',
      body: JSON.stringify({ ref: HEAD_REF, inputs: { kind: 'plain' } }),
    });
  }
  console.log(result.message);
  if (!result.pass) { process.exitCode = 1; }
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) { await main(); }
