import type { Octokit } from "@octokit/rest";

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

// The ETag of the same read paneIssues makes, so an unchanged list answers 304 and costs no rate limit (#441).
// Open PRs are in the list too, so any new or updated issue or PR changes it.
export const issueListTag = async (github: Octokit, repo: string): Promise<string | undefined> => {
  const { headers } = await github.rest.issues.listForRepo({ ...split(repo), state: "open", per_page: 100 });
  return headers.etag;
};
