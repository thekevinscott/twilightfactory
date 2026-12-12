import { escapeHtml } from '/html.js';

// Main is the goal line alone (#3232); its state, as tf's pane shows it (#2408), is only its label.
export const mainCard = main => {
  const label = main ? `main: ${main.label}` : 'main';
  const tone = main?.tone ? ` data-tone="${escapeHtml(main.tone)}"` : '';
  return `<section class="main" aria-label="${escapeHtml(label)}"${tone}></section>`;
};
