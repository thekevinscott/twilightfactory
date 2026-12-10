// mermaid is large, so it loads with the first diagram rather than with the page.
let loaded;
const mermaid = () => {
  loaded ??= import('mermaid').then(({ default: library }) => {
    library.initialize({ startOnLoad: false, theme: 'dark', securityLevel: 'strict' });
    return library;
  });
  return loaded;
};

const LIT = 'classDef current fill:#ffb547,stroke:#ffb547,color:#000,font-weight:bold';
const NODE = /(?<id>[A-Za-z][\w-]*)(?<open>\[\[|\[|\{|\()(?<label>[^\]})]*)(?:\]\]|\]|\}|\))/g;

// A README names each state by its node's label, except an agent the machine enters, drawn as a subroutine (`[[agent.md: …]]`).
const stateNode = (source, state) => {
  const nodes = [...source.matchAll(NODE)].map(({ groups }) => groups);
  return (nodes.find(({ label }) => label.trim() === state) ?? (state === 'AGENT' ? nodes.find(({ open }) => open === '[[') : undefined))?.id;
};

const lit = (source, state) => {
  const id = state ? stateNode(source, state) : undefined;
  return id ? `${source}\n    ${LIT}\n    class ${id} current` : source;
};

const drawn = new Map();
let count = 0;

// The machine's README flowchart with its current state lit (#2705). mermaid draws it once, off the paint, and `ready`
// repaints when it has; until then and after a failed draw it is an empty box.
export const diagramHtml = (source, state, ready) => {
  const text = lit(source, state);
  if (!drawn.has(text)) {
    drawn.set(text, '');
    count += 1;
    const id = `tf-machine-${count}`;
    mermaid()
      .then(library => library.render(id, text))
      .then(
        ({ svg }) => {
          drawn.set(text, svg);
          ready();
        },
        () => undefined,
      );
  }
  return `<div class="diagram">${drawn.get(text)}</div>`;
};
