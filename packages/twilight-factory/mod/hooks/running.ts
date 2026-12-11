import type { EngineInterface } from 'claude-code';

import type { Running } from '../types';

const LIVE = new Set(['pending', 'running', 'waiting']);

// Agents run inside Claude Code, so the issue rows mark this session's subagents that have not ended.
export async function liveAgents($: EngineInterface): Promise<Running[]> {
  return (await $.agent.list())
    .filter(agent => agent.kind === 'local_agent' && LIVE.has(agent.status))
    .map(({ id, description, cwd }) => ({ id, description, cwd }));
}
