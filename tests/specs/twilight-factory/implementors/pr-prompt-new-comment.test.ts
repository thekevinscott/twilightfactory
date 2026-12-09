/**
 * A new comment on a pull request starts its agent, but the prompt is built from what the loop's gh holds (#1797). Its held answer for the PR's own comments was read before that comment, so the agent missed the comment that started it.
 */
import * as gh from 'twilight-gh';
import { expect, test } from 'vitest';
import { agentPrompt } from '../../../../packages/twilight-factory/src/agent-prompt.ts';
import { repo } from './fakes.ts';

const old = {
  id: 1,
  body: 'An old note',
  created_at: '2026-12-08T20:00:00Z',
  user: { type: 'User' },
  issue_url: 'https://api.github.com/repos/owner/name/issues/40',
};
const fresh = {
  id: 2,
  body: 'Change the gate, please',
  created_at: '2026-12-08T21:29:46Z',
  user: { type: 'User' },
  issue_url: 'https://api.github.com/repos/owner/name/issues/40',
};

/** The prompt must show the comment that triggered the run, even when gh answers from a held read taken before the comment landed. */
test('A pull request agent started by a new comment gets that comment in its prompt', async () => {
  let posted = false;
  const fetch = async (url: string) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/pulls/40')) {
      return Response.json({
        number: 40,
        html_url: 'https://github.com/owner/name/pull/40',
        head: { ref: 'fix-thing', sha: 'abc' },
        base: { ref: 'main' },
        labels: [],
      });
    }
    if (pathname.endsWith('/issues/40/comments')) {
      return Response.json(posted ? [old, fresh] : [old]);
    }
    if (pathname.endsWith('/issues/comments')) {
      return Response.json(posted ? [fresh, old] : [old]);
    }
    return Response.json({});
  };
  const token = 'gho_pr_prompt_new_comment';
  const loop = gh.client(token, { request: { fetch } }, { paced: false });
  await agentPrompt(loop, repo, 'pr', 40);
  // The comment lands, and the loop's watch on the repository's recent comments sees it and starts the agent.
  posted = true;
  await gh.recentRepoComments(loop, repo);

  const held = gh.client(token, { request: { fetch } }, { paced: false, held: 'first' });
  const prompt = await agentPrompt(held, repo, 'pr', 40);
  expect(prompt).toContain('Change the gate, please');
});
