import type { Refuse } from 'test-proxy';

// The plain reads tf makes today, by route or GraphQL query, with the audit issues whose call sites make them
// (#1387-#1394). Each audit fix drops its number, an entry with none left goes, and the list ends empty.
export const plainReads: Record<string, number[]> = {
  'GET /repos/{owner}/{repo}/actions/jobs/{job_id}/logs': [1392],
  'GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs': [1390, 1391, 1392],
  'GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs': [1387, 1389, 1390, 1391, 1392],
  'GET /repos/{owner}/{repo}/check-runs/{check_run_id}/annotations': [1390, 1391, 1392],
  'GET /repos/{owner}/{repo}/commits/{ref}': [1387],
  'GET /repos/{owner}/{repo}/commits/{ref}/check-runs': [1387, 1391],
  'GET /repos/{owner}/{repo}/commits/{ref}/statuses': [1390],
  'GET /repos/{owner}/{repo}/compare/{basehead}': [1390, 1391],
  'GET /repos/{owner}/{repo}/git/commits/{commit_sha}': [1390],
  'GET /repos/{owner}/{repo}/issues': [1390, 1391],
  'GET /repos/{owner}/{repo}/issues/comments': [1391],
  'GET /repos/{owner}/{repo}/issues/{issue_number}': [1391, 1392],
  'GET /repos/{owner}/{repo}/issues/{issue_number}/comments': [1387, 1389, 1391, 1392],
  'GET /repos/{owner}/{repo}/issues/{issue_number}/sub_issues': [1391],
  'GET /repos/{owner}/{repo}/pulls': [1387, 1389, 1390, 1391],
  'GET /repos/{owner}/{repo}/pulls/{pull_number}': [1387, 1390, 1392],
  'GET /repos/{owner}/{repo}/pulls/{pull_number}/files': [1391],
  'GET /repos/{owner}/{repo}/releases/latest': [1390, 1391],
  'GET /repos/{owner}/{repo}/rulesets': [1390],
  'GET /repos/{owner}/{repo}/rulesets/{ruleset_id}': [1390],
  'query ClosingIssues': [1391],
  'query Conflicts': [1387],
  'query FixPullRequests': [1389],
  'query IssuePullRequestMap': [1389],
  'query IssuePullRequests': [1391, 1392],
  'query OpenPullRequestCloses': [1389, 1390, 1391],
  'query PullRequestDetails': [1387, 1391],
  'query PullRequestRecord': [2694],
  'query PullRequestRecords': [2694],
  'query RepositoryId': [1389],
};

const listedReads = Object.keys(plainReads);

const routes = listedReads
  .filter(entry => entry.startsWith('GET '))
  .map(entry => {
    // GitHub takes a workflow's file name for {workflow_id}, as tf's tests.yml reads do (#1431).
    const pattern = entry
      .slice('GET '.length)
      .replace(/\{(?!workflow_id\})\w+_(?:number|id)\}/g, '\\d+')
      .replace(/\{[^}]+\}/g, '[^/]+');
    return new RegExp(`^${pattern}$`);
  });

const queryName = (body: string) => {
  try {
    const { query, operationName } = JSON.parse(body) as { query?: unknown; operationName?: unknown };
    if (typeof operationName === 'string') {
      return operationName;
    }
    return typeof query === 'string' ? /^\s*query\s+(?<name>\w+)/.exec(query)?.groups?.name : undefined;
  } catch {
    // Not JSON, so no operation name.
  }
};

const listed = ({ method, url, body }: Parameters<Refuse>[0]) => {
  const { pathname } = new URL(url);
  if (pathname === '/graphql') {
    return listedReads.includes(`query ${queryName(body) ?? ''}`);
  }
  return method === 'GET' && routes.some(route => route.test(pathname));
};

const github = (url: string) => {
  const { hostname } = new URL(url);
  return hostname === 'github.com' || hostname.endsWith('.github.com');
};

// event-streams.ts runs the gh CLI's `event` commands, gh's own event path. tf runs the CLI for nothing else.
const ghCli = (headers: Parameters<Refuse>[1]) => String(headers['user-agent'] ?? '').startsWith('GitHub CLI');

// Claude Code looks up the pull request of a session's branch itself; that read is Claude Code's, not tf's.
const claudeCode = (headers: Parameters<Refuse>[1]) => String(headers['user-agent'] ?? '').startsWith('claude-code/');

// #1396: a GitHub request that bypassed packages/gh's client carries no x-tf-path, and a plain read must be listed.
export const offPath: Refuse = (request, headers) => {
  if (!github(request.url) || claudeCode(headers)) {
    return;
  }
  const path = headers['x-tf-path'] ?? (ghCli(headers) ? 'event' : undefined);
  if (path === undefined) {
    return 'no x-tf-path header: sent outside packages/gh';
  }
  if (path === 'read' && !listed(request)) {
    return 'a plain read outside tests/request-paths.ts';
  }
};
