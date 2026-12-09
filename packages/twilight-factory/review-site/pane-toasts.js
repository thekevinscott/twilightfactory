import { chatNotice, noticeText } from '../mod/hooks/notice-words.ts';

// What tf says in the browser pane, as Claude Code's toasts: the pane's own answers, and the loop's notices in the
// mod's fixed words (mod/hooks/notices.ts), each gone after a few seconds (#2109).

export const TOAST_MS = 5000;

export const mountToasts = holder => {
  const toast = text => {
    const shown = Object.assign(document.createElement('p'), { className: 'toast', textContent: text });
    holder.append(shown);
    setTimeout(() => shown.remove(), TOAST_MS);
  };
  new EventSource('/api/notices').addEventListener('message', ({ data }) => {
    const text = noticeText(data);
    if (text) {
      toast(`tf: ${chatNotice(text).text}`);
    }
  });
  return toast;
};
