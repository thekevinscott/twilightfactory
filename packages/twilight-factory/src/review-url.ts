import { askLoop } from './active-session.js';
import { githubRepo } from './github-repo.js';

// `tf review-server`: prints the URL tf's loop serves the review site at. With no loop there is nothing to serve (#1474).
export const printReviewUrl = async (checkout: string) => {
  const repo = await githubRepo(checkout).catch(() => undefined);
  const answer = repo === undefined ? undefined : await askLoop(repo, 'GET', '/review').catch(() => undefined);
  if (answer === undefined) {
    process.stderr.write("tf: tf isn't running: start it with `tf run`\n");
    process.exitCode = 1;
    return;
  }
  if (answer.status !== 200) {
    process.stderr.write(`tf: tf's loop could not serve the review site: ${String(answer.body.error)}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`${String(answer.body.url)}\n`);
};
