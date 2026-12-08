import type { EngineInterface } from 'claude-code'

// The mod brings the tf-worker agent type, so an agent starts in any repository, not only one with .claude/agents
// (#1330). A plugin's agents/ file would drop the guard: Claude Code ignores hooks there.
const BRIEF = 'worker/tf-worker.md'
const FALLBACK = 'tf-worker'

type Registers = Pick<EngineInterface, 'agent' | 'fs' | 'plugin' | 'ui'>

function field(head: string, key: string) {
  return head.match(new RegExp(`^${key}: (.*)$`, 'm'))?.[1]?.trim() ?? ''
}

// Registered again before each spawn, so nothing is kept between them; an unchanged spec is a no-op. When it fails, the
// spawn names the bare type and its refusal reads as no agent type.
export async function workerType($: Registers) {
  try {
    const { root } = $.plugin
    const [, head = '', brief = ''] = (await $.fs.read(`${root}/${BRIEF}`)).split(/^---$/m)
    const guard = { type: 'command', command: `node "${root}/worker/${field(head, 'guard')}"` }
    const { agent } = await $.agent.register({
      name: field(head, 'name'),
      description: field(head, 'description'),
      prompt: brief.trim(),
      tools: field(head, 'tools').split(/,\s*/),
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [guard] }] },
    })
    return agent
  } catch (error) {
    $.ui.log(`tf: couldn't register tf-worker: ${error instanceof Error ? error.message : String(error)}`, { to: 'debug' })
    return FALLBACK
  }
}

export const isWorkerType = (type: string | undefined) => type !== undefined && /(?:^|:)tf-worker$/.test(type)
