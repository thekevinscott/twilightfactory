// The browser pane's / search, as mod/hooks/search.tsx narrows the list (#2109): an issue whose number or title holds the
// text, or one of whose sub-issues does.

const matches = needle => issue => `#${issue.number} ${issue.title}`.toLowerCase().includes(needle) || (issue.subIssues ?? []).some(matches(needle));

export const searched = (issues, text) => {
  const needle = text.trim().toLowerCase();
  return needle === '' ? issues : issues.filter(matches(needle));
};

// The field under the status row: typing redraws the list, Enter gives the keys back to the list, and Escape closes it
// and shows the whole list, as Escape on the list does while it shows. `leave` rings the first row left.
export const mountSearch = ({ form, changed, leave }) => {
  const field = form.elements.search;
  let searching = false;
  const close = () => {
    searching = false;
    field.value = '';
    leave();
  };
  field.addEventListener('input', changed);
  field.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    leave();
  });
  return {
    kept: issues => (searching ? searched(issues, field.value) : issues),
    // / opens the field, or gives it back the keys with its text kept, as the mod's / does.
    open: () => {
      searching = true;
      changed();
      field.focus();
    },
    close,
    showing: () => searching,
  };
};
