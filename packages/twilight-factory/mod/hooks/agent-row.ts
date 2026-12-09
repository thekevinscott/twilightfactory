import type { AgentInfo, EngineInterface, Register } from 'claude-code';

import { TF_AGENT } from './worker-guard';

// Claude Code's agent list names a row by its type, tf:tf-worker for every agent tf starts. Its row names the target
// instead, and a subagent under it its parent and its number (#1719). Only `label` and `body` may change, so the body
// draws the engine's time and tokens columns too.

const GAP = 2;

function elapsed(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) {
    return `${s}s`;
  }
  if (s < 3600) {
    return `${Math.floor(s / 60)}m ${s % 60}s`;
  }
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

function tokens(n: number) {
  if (n < 1000) {
    return String(n);
  }
  return n < 1_000_000 ? `${(n / 1000).toFixed(1)}k` : `${(n / 1_000_000).toFixed(1)}m`;
}

// The tf agent at the top of the row's tree, and the row's number among that agent's subagents by start (0 for itself).
function rowName(agent: AgentInfo, all: AgentInfo[]) {
  const byId = new Map(all.map(each => [each.id, each]));
  let root = agent;
  while (root.parentId && byId.has(root.parentId)) {
    root = byId.get(root.parentId) as AgentInfo;
  }
  if (!TF_AGENT.test(root.description)) {
    return;
  }
  if (root.id === agent.id) {
    return root.description;
  }
  const under = (each: AgentInfo): boolean =>
    each.parentId === root.id || (each.parentId !== undefined && byId.has(each.parentId) && under(byId.get(each.parentId) as AgentInfo));
  const order = all.filter(under).sort((a, b) => a.startTime - b.startTime || a.id.localeCompare(b.id));
  return `${root.description} → ${order.findIndex(({ id }) => id === agent.id) + 1}`;
}

function agentRowBody(name: string, label: string, right: string, columns: number | undefined) {
  const words = label.split('\n')[0]?.trim() ?? '';
  const left = words && words !== name ? `${name}${' '.repeat(GAP)}${words}` : name;
  if (columns === undefined) {
    return `${left}${' '.repeat(GAP)}${right}`;
  }
  const room = Math.max(name.length, columns - right.length - GAP);
  const cut = left.length > room ? `${left.slice(0, Math.max(0, room - 1))}…` : left;
  return `${cut}${' '.repeat(Math.max(GAP, columns - cut.length - right.length))}${right}`;
}

async function named($: EngineInterface, agent: AgentInfo) {
  return rowName(agent, await $.agent.list());
}

export function agentRows(on: Parameters<Register>[0]) {
  on('ui.render', { component: 'AgentRow' }, async ($, e, next) => {
    const name = await named($, e.props).catch(() => undefined);
    if (name === undefined || e.props.isHidden || e.props.body !== undefined) {
      return next(e);
    }
    const right = `${elapsed(Date.now() - e.props.startTime)} · ↓ ${tokens(e.props.tokenCount)} tokens`;
    return next({ ...e, props: { ...e.props, body: agentRowBody(name, e.props.label, right, e.props.columns) } });
  });
}
