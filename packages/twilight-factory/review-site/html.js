import { Idiomorph } from 'idiomorph';

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ESCAPES[char]);

// Every view that redraws morphs its element into the new HTML, so each control keeps its element and focus across the
// redraw (#3021). Typed text lives in the views' drafts, which the HTML carries; idiomorph's ignoreActiveValue would also
// freeze a focused button's label.
export const morph = (element, html) => {
  Idiomorph.morph(element, html, { morphStyle: 'innerHTML' });
};

// Writes an element's HTML only when it differs from what this writer last wrote there, so an unchanged redraw keeps the
// element's selection and focus (#2249). True when it wrote.
export const htmlWriter = () => {
  const written = new WeakMap();
  return (element, html) => {
    if (written.get(element) === html) {
      return false;
    }
    written.set(element, html);
    morph(element, html);
    return true;
  };
};

// Setting `hidden` writes the attribute even when unchanged, which a redraw that changes nothing must not do (#2249).
export const hideWhen = (element, hidden) => {
  if (element.hidden !== hidden) {
    element.hidden = hidden;
  }
};
