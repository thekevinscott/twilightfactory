import { marked } from 'marked';

const PARTS = ['Changed', 'Why', 'Risk', 'Check'] as const;
const LABELED = /^(?<changed>Changed:[\s\S]*?)^(?<why>Why:[\s\S]*?)^(?<risk>Risk:[\s\S]*?)^(?<check>Check:[\s\S]*)$/m;

const part = (text: string, label: string) => marked.parse(text.slice(label.length + 1).trim(), { async: false });

// A comment in Changed/Why/Risk/Check parts renders each under its label, Check set apart (#2593). Older flags stay one block.
export const commentHtml = (comment: string): string => {
  const match = LABELED.exec(comment.trim());
  if (!match?.groups) {
    return marked.parse(comment, { async: false });
  }
  const { groups } = match;
  const [changed, why, risk, check] = PARTS.map(label => part(groups[label.toLowerCase()] ?? '', label));
  const section = (label: string, html: string | undefined) =>
    `<section class="flag-part" data-part="${label.toLowerCase()}">\n<h4>${label}</h4>\n${html}</section>\n`;
  return `${section('Changed', changed)}${section('Why', why)}${section('Risk', risk)}<aside class="flag-check" data-part="check">\n<h4>Check</h4>\n${check}</aside>\n`;
};
