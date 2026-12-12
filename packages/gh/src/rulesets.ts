import { createHash } from 'node:crypto';
import { defineWatcher, type Found } from './events.js';

export interface RulesetRule {
  type: string;
  parameters?: Record<string, unknown>;
}

// One of the repository's rulesets as GitHub's detail read gives it, `rules` included.
export interface Ruleset {
  id: number;
  name: string;
  target?: string;
  source_type?: string;
  enforcement: string;
  conditions?: { ref_name?: { include?: string[]; exclude?: string[] } };
  bypass_actors?: unknown[];
  rules?: RulesetRule[];
  updated_at?: string;
}

// Poll only: the list leaves out each ruleset's rules, so each is read on its own, all with ETags. GitHub moves a
// ruleset's `updated_at` on every edit, so the key changes with it.
export const rulesetWatcher = () =>
  defineWatcher({
    types: ['rulesets.changed'],
    poll: async ({ get }): Promise<Found<Ruleset[]>[]> => {
      const summaries = await get<{ id: number }[]>('GET /repos/{owner}/{repo}/rulesets', { includes_parents: false });
      const rulesets = await Promise.all(summaries.map(({ id }) => get<Ruleset>('GET /repos/{owner}/{repo}/rulesets/{ruleset_id}', { ruleset_id: id })));
      const key = createHash('sha1').update(JSON.stringify(rulesets)).digest('hex');
      return [{ type: 'rulesets.changed', key, data: rulesets }];
    },
  });
