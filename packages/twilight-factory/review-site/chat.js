// The chat lives in this browser alone, so it survives card changes and reloads without tf storing anything (#1628).
const LOG = 'tf-review-chat';
const COLLAPSED = 'tf-review-chat-collapsed';

const saved = () => {
  try {
    const { messages = [], session } = JSON.parse(localStorage.getItem(LOG) ?? '{}');
    return { messages, session };
  } catch {
    return { messages: [] };
  }
};

export const mountChat = (aside, openReview) => {
  const toggle = aside.querySelector('[data-chat-toggle]');
  const log = aside.querySelector('.chat-log');
  const form = aside.querySelector('form');
  const box = form.querySelector('textarea');
  const send = form.querySelector('button');
  let { messages, session } = saved();

  const render = () => {
    log.replaceChildren(...messages.map(({ role, text }) => Object.assign(document.createElement('p'), { className: `message ${role}`, textContent: text })));
    log.scrollTop = log.scrollHeight;
  };

  // The tf pane above the log redraws as its snapshot arrives, shrinking the log; keep a log read to its end there.
  let pinned = true;
  log.addEventListener('scroll', () => {
    pinned = log.scrollHeight - log.scrollTop - log.clientHeight < 2;
  });
  new ResizeObserver(() => {
    if (pinned) {
      log.scrollTop = log.scrollHeight;
    }
  }).observe(log);

  const add = message => {
    messages = [...messages, message];
    localStorage.setItem(LOG, JSON.stringify({ messages, session }));
    render();
  };

  const collapse = collapsed => {
    document.body.classList.toggle('chat-collapsed', collapsed);
    aside.querySelector('.chat-body').hidden = collapsed;
    toggle.setAttribute('aria-label', collapsed ? 'Expand chat' : 'Collapse chat');
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.textContent = collapsed ? '›' : '‹';
    localStorage.setItem(COLLAPSED, collapsed ? '1' : '');
  };

  toggle.addEventListener('click', () => collapse(!document.body.classList.contains('chat-collapsed')));

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const { value } = box;
    const message = value.trim();
    if (message === '') {
      return;
    }
    box.value = '';
    send.disabled = true;
    add({ role: 'user', text: message });
    const answer = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, session, review: openReview() }),
    }).catch(() => undefined);
    const body = answer?.ok ? await answer.json() : undefined;
    session = body?.session ?? session;
    add(body ? { role: 'assistant', text: body.reply } : { role: 'error', text: "Claude Code didn't answer." });
    send.disabled = false;
  });

  box.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  collapse(localStorage.getItem(COLLAPSED) === '1');
  render();
};
