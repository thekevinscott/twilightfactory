import { escapeHtml } from '/html.js';

export const empty = text => `<p class="empty">${text}</p>`;

export const numbered = number => `#${number}`;

export const span = (name, text) => `<span class="${name}">${escapeHtml(text)}</span>`;

export const link = (url, inner, name = '') => `<a class="${name}" href="${escapeHtml(url)}" target="_blank" rel="noreferrer">${inner}</a>`;
