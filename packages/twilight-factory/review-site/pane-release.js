const failure = async answer => {
  const body = answer ? await answer.json().catch(() => ({})) : {};
  return body.error ? `: ${body.error}` : '';
};

// The status row's release button, as mod/hooks/release.ts cuts it (#2252): Kevin confirms with the mod's question, then
// the loop cuts the release at the offered sha. A click on `row`'s button cuts what `offered` returns, `changed` redraws
// the pane, `tell` shows the outcome.
export const releaseButton = ({ row, offered, changed, tell }) => {
  let releasing = false;
  const post = async ({ sha, tag }) => {
    releasing = true;
    changed();
    const name = tag ?? sha.slice(0, 7);
    const answer = await fetch(`/api/release?sha=${encodeURIComponent(sha)}`, { method: 'POST' }).catch(() => undefined);
    const why = answer?.ok ? '' : await failure(answer);
    releasing = false;
    tell(answer?.ok ? `tf: released ${name}` : `tf: couldn't release ${name}${why}`);
    changed();
  };
  const cut = (release = {}) => {
    if (releasing) {
      return;
    }
    if (!(release.due && release.sha)) {
      tell('tf: no release due');
      return;
    }
    // biome-ignore lint/suspicious/noAlert: the mod asks in a dialog too.
    if (globalThis.confirm(`${release.since}. Release ${release.sha.slice(0, 7)} as ${release.tag}?`)) {
      void post(release);
    }
  };
  row.addEventListener('click', event => {
    if (event.target.closest('[data-action=release]')) {
      cut(offered());
    }
  });
  return { releasing: () => releasing };
};
