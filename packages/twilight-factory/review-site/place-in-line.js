import { escapeHtml } from '/html.js';

// tf's place-in-line badge (#3256): where something waits in a queue whose time left can't be known, as the countdown
// clock (#2944) is for a known deadline. Its number is its place, first for the one that has waited longest.
const ordinal = at => {
  const tens = at % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[at % 10] ?? 'th');
  return `${at}${suffix}`;
};

export const placeInLine = ({ at, of, label }) => {
  const said = `${ordinal(at)} of ${of} ${label}`;
  return `<span class="place-in-line" role="img" aria-label="${escapeHtml(said)}" title="${escapeHtml(said)}">${Number(at)}</span>`;
};
