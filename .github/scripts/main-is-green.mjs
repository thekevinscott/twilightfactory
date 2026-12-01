// The "Main is green" gate. A pull request labeled run-ci passes or fails with its own
// tests.yml run on its head; any other pull request passes or fails with main.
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

export const decide = ({ optedIn, ownRun = null, mainRun = null }) => {
  if (optedIn) {
    if (ownRun === null) {
      return { pass: false, dispatch: true, message: `${RUN_CI_LABEL}: no ${WORKFLOW} run on this head; dispatched one, waiting on it` };
    }
    if (ownRun.status !== 'completed') {
      return { pass: false, dispatch: false, message: `${RUN_CI_LABEL}: waiting on ${ownRun.html_url}` };
    }
    return ownRun.conclusion === 'success'
      ? { pass: true, dispatch: false, message: `${RUN_CI_LABEL}: this head is green: ${ownRun.html_url}` }
      : { pass: false, dispatch: false, message: `${RUN_CI_LABEL}: this head is red (${ownRun.conclusion}): ${ownRun.html_url}` };
  }
  if (mainRun === null || !isRed(mainRun)) {
    return { pass: true, dispatch: false, message: 'main is green' };
  }
  return { pass: false, dispatch: false, message: `main is red (${mainRun.conclusion}): ${mainRun.html_url}` };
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
  const optedIn = labels.some(label => label.name === RUN_CI_LABEL);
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
  const result = optedIn
    ? decide({ optedIn, ownRun: (await runs(`head_sha=${HEAD_SHA}&per_page=1`))[0] ?? null })
    // biome-ignore lint/security/noSecrets: a query string, not a secret
    : decide({ optedIn, mainRun: await lastTestedRun(await runs('branch=main&status=completed&per_page=100'), hitTimeout) });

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
