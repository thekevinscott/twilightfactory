export const done = review => Boolean(review.reviewed || review.pending);

// One pull request's flags sit together (#2590). A flag names its writer, `issue #N` or `pr #N`, and every flag of one
// pull request shares it.
const group = review => review.source || review.pr?.number || review.commit || review.hash;

const newest = (a, b) => String(b.created ?? '').localeCompare(String(a.created ?? ''));

const byFlag = (a, b) => Number(a.level) - Number(b.level) || newest(a, b);

// Unreviewed first, then groups by their most severe flag, then newest.
export const order = reviews => {
  const groups = new Map();
  for (const review of reviews) {
    const key = `${done(review)}\u0000${group(review)}`;
    groups.set(key, [...(groups.get(key) ?? []), review]);
  }
  return [...groups.values()]
    .map(flags => flags.sort(byFlag))
    .sort((a, b) => Number(done(a[0])) - Number(done(b[0])) || byFlag(a[0], b[0]))
    .flat();
};

export const step = (index, delta, length) => Math.min(Math.max(index + delta, 0), Math.max(length - 1, 0));

// Flags filed by one issue's or pull request's agent ride that one pull request, whatever their level.
export const siblings = (all, review) =>
  /^(?:issue|pr) #\d+$/.test(review.source ?? '') && !done(review)
    ? all.filter(other => other.source === review.source && !done(other)).map(other => other.hash)
    : [];
