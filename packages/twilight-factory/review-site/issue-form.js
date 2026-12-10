// File an issue's text box on a card: Kevin's words lead the issue it files (#2609).
// `drafts` holds each open box's text by hash, so a redraw keeps what was typed.
export const mountIssueForm = (main, { drafts, show, load, post }) => {
  const closeDraft = hash => {
    drafts.delete(hash);
    show();
  };

  main.addEventListener('click', event => {
    const open = event.target.closest('[data-file-issue]');
    if (open) {
      const hash = open.dataset.fileIssue;
      drafts.set(hash, drafts.get(hash) ?? '');
      show();
      main.querySelector('[data-issue-form] textarea')?.focus();
      return;
    }
    const cancel = event.target.closest('[data-cancel-issue]');
    if (cancel) {
      closeDraft(cancel.closest('[data-issue-form]').dataset.issueForm);
    }
  });

  main.addEventListener('input', event => {
    const form = event.target.closest('[data-issue-form]');
    if (form) {
      drafts.set(form.dataset.issueForm, event.target.value);
    }
  });

  main.addEventListener('keydown', event => {
    const form = event.key === 'Escape' && event.target.closest('[data-issue-form]');
    if (form) {
      event.preventDefault();
      closeDraft(form.dataset.issueForm);
    }
  });

  main.addEventListener('submit', async event => {
    const form = event.target.closest('[data-issue-form]');
    if (!form) {
      return;
    }
    event.preventDefault();
    const textarea = form.querySelector('textarea');
    const text = textarea.value.trim();
    if (!text) {
      textarea.focus();
      return;
    }
    const submit = form.querySelector('button');
    submit.disabled = true;
    const hash = form.dataset.issueForm;
    const init = { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) };
    if (await post('File an issue', `/api/reviews/${encodeURIComponent(hash)}/issue`, init)) {
      drafts.delete(hash);
      await load();
      return;
    }
    submit.disabled = false;
  });
};
