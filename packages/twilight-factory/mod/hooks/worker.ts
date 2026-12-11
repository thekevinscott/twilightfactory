import type { EngineInterface } from 'claude-code';

// The mod brings the tf-worker agent type, so an agent starts in any repository, not only one with .claude/agents
// (#1330). A plugin's agents/ file would drop the guard: Claude Code ignores hooks there.
const BRIEF = 'worker/tf-worker.md';

type Registers = Pick<EngineInterface, 'agent' | 'fs' | 'plugin' | 'ui'>;

function field(head: string, key: string) {
  return head.match(new RegExp(`^${key}: (.*)$`, 'm'))?.[1]?.trim() ?? '';
}

// Registered again before each spawn, so nothing is kept between them; an unchanged spec is a no-op. Claude Code refuses
// to load the mod when $.plugin is read other than as $.plugin.root or $.plugin.name (#1485).
export async function workerType($: Registers): Promise<{ agent: string; error?: undefined } | { agent?: undefined; error: string }> {
  try {
    const [, head = '', brief = ''] = (await $.fs.read(`${$.plugin.root}/${BRIEF}`)).split(/^---$/m);
    const guard = { type: 'command', command: `node "${$.plugin.root}/worker/${field(head, 'guard')}"` };
    const { agent } = await $.agent.register({
      name: field(head, 'name'),
      description: field(head, 'description'),
      prompt: brief.trim(),
      tools: field(head, 'tools').split(/,\s*/),
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [guard] }] },
    });
    return { agent };
  } catch (error) {
    const text = `couldn't register tf-worker: ${error instanceof Error ? error.message : String(error)}`;
    $.ui.log(`tf: ${text}`, { to: 'debug' });
    return { error: text };
  }
}

export const isWorkerType = (type: string | undefined) => type !== undefined && /(?:^|:)tf-worker$/.test(type);
