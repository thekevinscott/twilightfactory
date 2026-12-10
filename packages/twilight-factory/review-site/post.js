// POSTs to the loop's api; on failure shows why in the card's error line and answers false.
export const postTo = errorLine => async (name, where, init) => {
  errorLine.hidden = true;
  const answer = await fetch(where, { method: 'POST', ...init }).catch(() => undefined);
  if (answer?.ok) {
    return true;
  }
  const body = await answer?.json().catch(() => ({}));
  const why = body?.error ?? (answer?.status === 404 ? 'its review file was not found' : `the loop answered ${answer?.status ?? 'nothing'}`);
  errorLine.textContent = `${name} failed: ${why}`;
  errorLine.hidden = false;
  return false;
};
