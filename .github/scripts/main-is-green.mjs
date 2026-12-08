// The "Main is green" gate. A pull request labeled run-ci passes or fails with its own
// tests.yml run on its head; any other pull request passes or fails with main.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export const RUN_CI_LABEL = 'run-ci';
// The check main requires under the train ruleset. train-tests.yml reports it only for train heads,
// so the gate reports it for a run-ci head whose own run passed (#1869).
export const TRAIN_CHECK = 'Train tests';
const WORKFLOW = 'tests.yml';
// GitHub reports a job that hit `timeout-minutes` as cancelled, same as a manual cancel; only this annotation tells them apart.
const TIMEOUT_ANNOTATION = 'The job has exceeded the maximum execution time';

// Same rule as packages/gh: only a failure or a job timeout is red, and runs that never finished testing are skipped.
const isRed = run => run.conclusion === 'failure' || run.conclusion === 'timed_out';

export const lastTestedRun = async (runs, hitTimeout) => {
  for (const listed of runs) {
    const run = listed.conclusion === 'cancelled' && (await hitTimeout(listed.id)) ? { ...listed, conclusion: 'timed_out' } : listed;
    if (run.conclusion === 'success' || isRed(run)) {
      return run;
    }
  }
  return null;
};

// The fix for the last red main: the most recently merged pull request labeled run-ci (#498).
export const latestFix = pulls =>
  pulls.filter(pull => pull.merged_at && pull.labels.some(label => label.name === RUN_CI_LABEL)).sort((a, b) => b.merged_at.localeCompare(a.merged_at))[0] ??
  null;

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
    if (!failed(job.conclusion) || NOT_GATES.has(job.name)) {
      continue;
    }
    const shard = SHARD.exec(job.name)?.groups.shard;
    if (shard === undefined) {
      failures.push(job.name);
      continue;
    }
    const files = (reports[shard]?.testResults ?? []).filter(file => file.status === 'failed');
    if (files.length === 0) {
      return null;
    }
    for (const file of files) {
      const tests = file.assertionResults.filter(test => test.status === 'failed');
      failures.push(...(tests.length === 0 ? [file.name] : tests.map(test => `${file.name} > ${test.fullName}`)));
    }
  }
  return failures;
};

// What decides which tests run. A run-ci pull request's own run uses its branch's copy of these, so one that
// changes them could narrow the run that judges it (#1718).
const TEST_HARNESS = ['.github/workflows/tests.yml', '.github/actions/setup-tests/', 'tests/docker/', 'tests/vitest.config.ts'];
export const testHarnessChanges = paths =>
  paths.filter(path => TEST_HARNESS.some(harness => (harness.endsWith('/') ? path.startsWith(harness) : path === harness)));

// A patch whose every edit moves a `uses:` action to another version of itself. That doesn't change what the run tests.
const USES = /^\s*(?:-\s+)?uses:\s*[^@\s]+@\S+\s*$/;
export const onlyActionBumps = patch => {
  if (typeof patch !== 'string') {
    return false;
  }
  const removed = [];
  const added = [];
  for (const line of patch.split('\n')) {
    const [sign] = line;
    if (line.startsWith('@@') || (sign !== '-' && sign !== '+')) {
      continue;
    }
    const body = line.slice(1);
    if (!USES.test(body)) {
      return false;
    }
    (sign === '-' ? removed : added).push(body.replace(/@\S+/, '@'));
  }
  return removed.length > 0 && removed.length === added.length && removed.every((line, i) => line === added[i]);
};

// `files` as GitHub lists a pull request's files.
export const harnessChangesOf = files =>
  testHarnessChanges(
    files.filter(file => !(file.status === 'modified' && onlyActionBumps(file.patch))).flatMap(file => [file.filename, file.previous_filename].filter(Boolean)),
  );

export const newFailures = (own, onMain) => (own === null || onMain === null ? null : own.filter(failure => !onMain.includes(failure)));

// tf reads this annotation off the gate's check run and lists it first in a run-ci pull request's agent prompt (#1664).
export const BEYOND_MAIN_TITLE = 'Failures beyond main';
const escapeData = text => text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
export const beyondMainAnnotation = failures => (failures?.length ? `::error title=${BEYOND_MAIN_TITLE}::${escapeData(failures.join('\n'))}` : null);

// GitHub takes a few seconds to list a dispatched run. The dispatching gate run waits for it,
// so the next gate run on the head, queued behind it, finds the run instead of dispatching another (#1677).
export const waitForListed = async (list, sleep, tries = 30) => {
  for (let attempt = 0; attempt < tries; attempt += 1) {
    const run = await list();
    if (run !== null) {
      return run;
    }
    await sleep();
  }
  return null;
};

const decideRunCi = (ownRun, harnessChanges) => {
  if (harnessChanges.length > 0) {
    return {
      pass: false,
      dispatch: false,
      message: `${RUN_CI_LABEL}: this pull request changes what its own run tests (${harnessChanges.join(', ')}), so that run can't judge it`,
    };
  }
  if (ownRun === null) {
    return { pass: false, dispatch: true, message: `${RUN_CI_LABEL}: no ${WORKFLOW} run on this head; dispatched one, waiting on it` };
  }
  if (ownRun.status !== 'completed') {
    return { pass: false, dispatch: false, message: `${RUN_CI_LABEL}: waiting on ${ownRun.html_url}` };
  }
  if (ownRun.conclusion === 'success') {
    return { pass: true, dispatch: false, message: `${RUN_CI_LABEL}: this head is green: ${ownRun.html_url}` };
  }
  return { pass: false, dispatch: false, message: `${RUN_CI_LABEL}: this head is red (${ownRun.conclusion}): ${ownRun.html_url}` };
};

// `fix` is the latest fix pull request and its own tests.yml run, given only when main's head is that pull request's code
// and main has not run on it since: its green run already tested main's code, so main counts as green (#498).
// A run-ci pull request passes only when its own run passed in full: no partial fixes (#1701).
// `harnessChanges` is the files this pull request changes that decide which tests run.
export const decide = ({ optedIn, ownRun = null, mainRun = null, fix = null, harnessChanges = [] }) => {
  if (optedIn) {
    return decideRunCi(ownRun, harnessChanges);
  }
  if (mainRun === null || !isRed(mainRun)) {
    return { pass: true, dispatch: false, message: 'main is green' };
  }
  if (fix?.run?.status === 'completed' && fix.run.conclusion === 'success') {
    return { pass: true, dispatch: false, message: `main's code passed in fix #${fix.number}: ${fix.run.html_url}` };
  }
  return { pass: false, dispatch: false, message: `main is red (${mainRun.conclusion}): ${mainRun.html_url}` };
};

// How long to wait before retrying a rate-limited response, or null when it isn't one. Gate runs share the
// workflow token's limit, so a burst of them can spend it before a run-ci head's tests are dispatched (#1790).
export const rateLimitWait = (status, headers, body, now) => {
  if (status !== 403 && status !== 429) {
    return null;
  }
  const retryAfter = Number(headers.get('retry-after'));
  if (retryAfter > 0) {
    return retryAfter * 1000;
  }
  if (headers.get('x-ratelimit-remaining') === '0') {
    return Math.max(0, Number(headers.get('x-ratelimit-reset')) * 1000 - now()) + 1000;
  }
  return status === 429 || /rate limit/i.test(body) ? 60_000 : null;
};

const RATE_LIMIT_TRIES = 5;

export const gate = async ({ env, fetch, sleep, now }) => {
  const { GH_TOKEN, REPO, PR, HEAD_SHA, HEAD_REF } = env;
  const request = async (path, init = {}) => {
    for (let attempt = 1; ; attempt += 1) {
      const response = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${GH_TOKEN}`, accept: 'application/vnd.github+json' },
      });
      if (response.ok || attempt === RATE_LIMIT_TRIES) {
        return response;
      }
      const body = await response.clone().text();
      const wait = rateLimitWait(response.status, response.headers, body, now);
      if (wait === null) {
        return response;
      }
      console.log(`${init.method ?? 'GET'} ${path}: rate limited (${response.status}); retrying in ${Math.ceil(wait / 1000)}s`);
      await sleep(wait);
    }
  };
  const api = async (path, init = {}) => {
    const response = await request(path, init);
    if (!response.ok) {
      throw new Error(`${init.method ?? 'GET'} ${path}: ${response.status} ${await response.text()}`);
    }
    return response.status === 204 ? null : response.json();
  };

  const workflow = await request(`/actions/workflows/${WORKFLOW}`);
  if (workflow.status === 404) {
    console.log(`No ${WORKFLOW} in ${REPO}.`);
    return null;
  }

  // Read the labels fresh: a re-run replays the original event payload.
  const labels = await api(`/issues/${PR}/labels`);
  const optedIn = labels.some(label => label.name === RUN_CI_LABEL);
  const runs = async query => (await api(`/actions/workflows/${WORKFLOW}/runs?${query}`)).workflow_runs;
  const hitTimeout = async runId => {
    const { jobs } = await api(`/actions/runs/${runId}/jobs?per_page=100`);
    for (const job of jobs) {
      if (job.conclusion !== 'cancelled') {
        continue;
      }
      const annotations = await api(`/check-runs/${job.id}/annotations?per_page=100`);
      if (annotations.some(annotation => annotation.message?.startsWith(TIMEOUT_ANNOTATION))) {
        return true;
      }
    }
    return false;
  };
  // The latest fix pull request, when main's head is its code and main has not run on that head yet.
  const fixOnHead = async mainRun => {
    const fix = latestFix(await api('/pulls?state=closed&sort=updated&direction=desc&per_page=100'));
    if (fix === null) {
      return null;
    }
    const head = await api('/commits/main');
    if (head.sha === mainRun.head_sha) {
      return null;
    }
    const fixTree = (await api(`/git/commits/${fix.head.sha}`)).tree.sha;
    if (fixTree !== head.commit.tree.sha) {
      return null;
    }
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
      if (shard !== undefined && existsSync(path)) {
        reports[shard] = JSON.parse(readFileSync(path, 'utf8'));
      }
    }
    return runFailures(jobs, reports);
  };
  const changedFiles = async () => {
    const all = [];
    for (let page = 1; ; page += 1) {
      const files = await api(`/pulls/${PR}/files?per_page=100&page=${page}`);
      all.push(...files);
      if (files.length < 100) {
        return all;
      }
    }
  };
  const decideOwn = async () => {
    const harnessChanges = harnessChangesOf(await changedFiles());
    const ownRun = (await runs(`head_sha=${HEAD_SHA}&per_page=1`))[0] ?? null;
    if (harnessChanges.length > 0 || ownRun?.status !== 'completed' || ownRun.conclusion === 'success') {
      return decide({ optedIn, ownRun, harnessChanges });
    }
    const mainRun = await lastMainRun();
    if (mainRun !== null && isRed(mainRun)) {
      const annotation = beyondMainAnnotation(newFailures(await failuresOf(ownRun.id), await failuresOf(mainRun.id)));
      if (annotation !== null) {
        console.log(annotation);
      }
    }
    return decide({ optedIn, ownRun });
  };
  const result = optedIn ? await decideOwn() : await decideMain();

  if (result.dispatch) {
    await api(`/actions/workflows/${WORKFLOW}/dispatches`, {
      method: 'POST',
      body: JSON.stringify({ ref: HEAD_REF, inputs: { kind: 'plain' } }),
    });
    await waitForListed(
      async () => (await runs(`head_sha=${HEAD_SHA}&per_page=1`))[0] ?? null,
      () => sleep(2000),
    );
  }
  if (optedIn && result.pass) {
    await api(`/statuses/${HEAD_SHA}`, {
      method: 'POST',
      body: JSON.stringify({ state: 'success', context: TRAIN_CHECK, description: result.message.slice(0, 140) }),
    });
  }
  return result;
};

const main = async () => {
  const result = await gate({ env: process.env, fetch: globalThis.fetch, sleep: delay, now: Date.now });
  if (result === null) {
    return;
  }
  // An error annotation puts the reason on the check run, where tf reads it (#1794).
  console.log(result.pass ? result.message : `::error::${result.message}`);
  if (!result.pass) {
    process.exitCode = 1;
  }
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main();
}
