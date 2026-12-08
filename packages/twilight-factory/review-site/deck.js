const behind = (reviews, hash) => {
  const at = reviews.findIndex(review => review.hash === hash && !review.reviewed);
  if (at === -1) { return reviews; }
  const rest = reviews.filter((_, index) => index !== at);
  const open = rest.filter(review => !review.reviewed).length;
  return [...rest.slice(0, open), reviews[at], ...rest.slice(open)];
};

export const order = (reviews, skipped = []) =>
  skipped.reduce(
    behind,
    [...reviews].sort((a, b) => Number(Boolean(a.reviewed)) - Number(Boolean(b.reviewed)) || Number(a.level) - Number(b.level)),
  );

export const requeue = (skipped, hash) => [...skipped.filter(name => name !== hash), hash];

export const step = (index, delta, length) => Math.min(Math.max(index + delta, 0), Math.max(length - 1, 0));

export const position = (index, length) => `${index + 1} / ${length}`;
