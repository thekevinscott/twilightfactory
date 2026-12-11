import { escapeHtml } from '/html.js';
import { breaksList } from './system-breaks.js';
import { span } from './system-html.js';

// Main's state as tf's pane shows it (#2408); under trains that is always passing (#1924).
export const mainCard = (main, breaks) => {
  const health = main ? `<p>${span('health', main.label)}</p>` : '';
  const tone = main?.tone ? ` data-tone="${escapeHtml(main.tone)}"` : '';
  return `<section class="main"${tone}><h2>main</h2>${health}${breaksList(breaks)}</section>`;
};
