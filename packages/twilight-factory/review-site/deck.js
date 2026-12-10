export const done = review => Boolean(review.reviewed || review.pending);

export const order = reviews => [...reviews].sort((a, b) => Number(done(a)) - Number(done(b)) || Number(a.level) - Number(b.level));

export const step = (index, delta, length) => Math.min(Math.max(index + delta, 0), Math.max(length - 1, 0));
