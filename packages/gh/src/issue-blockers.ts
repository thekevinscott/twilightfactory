import type { GH } from './gh.js';

export interface IssueBlockers {
  // The open issues that block it, or undefined while no event has named them.
  of: (issue: number) => number[] | undefined;
  stop: () => void;
}

// Each open issue's open blockers, as the issue events name them (#2183). Subscribe before the first poll, which names them
// for every open issue.
export const issueBlockers = (events: GH, onChange: () => void = () => undefined): IssueBlockers => {
  const known = new Map<number, number[]>();
  const stop = events.on('issues', ({ type, data }) => {
    const before = known.get(data.number)?.join(',');
    if (type === 'issues.closed') {
      known.delete(data.number);
    } else if (data.blockers !== undefined) {
      known.set(data.number, data.blockers);
    }
    if (known.get(data.number)?.join(',') !== before) {
      onChange();
    }
  });
  return { of: issue => known.get(issue), stop };
};
