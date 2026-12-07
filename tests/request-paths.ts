import type { Refuse } from 'test-proxy';

// <FLAG:2> Every GET route and GraphQL query packages/gh and tf read today, from a scan of the source rather than the
// audit's list (#1387-#1394), so it may hold routes only polls read. Each audit fix removes its entries; it ends empty.
export const plainReads = [
  'GET /repos/{owner}/{repo}/actions/jobs/{job_id}/logs',
  'GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs',
  'GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs',
  'GET /repos/{owner}/{repo}/check-runs/{check_run_id}/annotations',
  'GET /repos/{owner}/{repo}/commits/{ref}',
  'GET /repos/{owner}/{repo}/commits/{ref}/check-runs',
  'GET /repos/{owner}/{repo}/commits/{ref}/statuses',
  'GET /repos/{owner}/{repo}/compare/{basehead}',
  'GET /repos/{owner}/{repo}/git/commits/{commit_sha}',
  'GET /repos/{owner}/{repo}/issues',
  'GET /repos/{owner}/{repo}/issues/comments',
  'GET /repos/{owner}/{repo}/issues/{issue_number}',
  'GET /repos/{owner}/{repo}/issues/{issue_number}/comments',
  'GET /repos/{owner}/{repo}/issues/{issue_number}/sub_issues',
  'GET /repos/{owner}/{repo}/pulls',
  'GET /repos/{owner}/{repo}/pulls/{pull_number}',
  'GET /repos/{owner}/{repo}/pulls/{pull_number}/files',
  'GET /repos/{owner}/{repo}/releases/latest',
  'query Changed',
  'query ClosingIssues',
  'query Conflicts',
  'query FixPullRequests',
  'query IssuePullRequests',
  'query PullRequestDetails',
  'query RepositoryId',
  'query WaitsOn',
];

const routes = plainReads.filter(entry => entry.startsWith('GET ')).map(entry => {
  const pattern = entry.slice('GET '.length).replace(/\{[^}]+\}/g, '[^/]+');
  return new RegExp(`^${pattern}$`);
});

const queryName = (body: string) => {
  try {
    const { query, operationName } = JSON.parse(body) as { query?: unknown; operationName?: unknown };
    if (typeof operationName === 'string') { return operationName; }
    return typeof query === 'string' ? /^\s*query\s+(?<name>\w+)/.exec(query)?.groups?.name : undefined;
  } catch {
    // Not JSON, so no operation name.
  }
};

const listed = ({ method, url, body }: Parameters<Refuse>[0]) => {
  const { pathname } = new URL(url);
  if (pathname === '/graphql') { return plainReads.includes(`query ${queryName(body) ?? ''}`); }
  return method === 'GET' && routes.some(route => route.test(pathname));
};

const github = (url: string) => {
  const { hostname } = new URL(url);
  return hostname === 'github.com' || hostname.endsWith('.github.com');
};

// #1396: a GitHub request that bypassed packages/gh's client carries no x-tf-path, and a plain read must be listed.
export const offPath: Refuse = (request, headers) => {
  if (!github(request.url)) { return; }
  const path = headers['x-tf-path'];
  if (path === undefined) { return 'no x-tf-path header: sent outside packages/gh'; }
  if (path === 'read' && !listed(request)) { return 'a plain read outside tests/request-paths.ts'; }
};
