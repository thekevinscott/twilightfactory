export const order = reviews =>
  [...reviews].sort((a, b) => Number(Boolean(a.reviewed)) - Number(Boolean(b.reviewed)) || Number(a.level) - Number(b.level));

export const step = (index, delta, length) => Math.min(Math.max(index + delta, 0), Math.max(length - 1, 0));

export const position = (index, length) => `${index + 1} / ${length}`;
