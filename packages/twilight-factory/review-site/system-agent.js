import { escapeHtml } from '/html.js';

// A failed train's culprit's agent and how it is doing; a working one opens in the chat (#2870).
export const agentLine = agent => {
  if (!agent) {
    return '';
  }
  const text = `${agent.name} ${agent.status}`;
  const inner =
    agent.status === 'working'
      ? `<button type="button" class="open-agent" data-agent="${escapeHtml(agent.name)}">${escapeHtml(text)}</button>`
      : escapeHtml(text);
  return `<p class="agent" data-agent-status="${escapeHtml(agent.status)}">${inner}</p>`;
};
