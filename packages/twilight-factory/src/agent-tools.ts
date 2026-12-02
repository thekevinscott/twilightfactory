import { type ExtensionAPI, isToolCallEventType } from "@earendil-works/pi-coding-agent";
import { agentToolList, blockedCommand } from "./tool-list.js";

export { refusal, TOOLS } from "./tool-list.js";

// Loaded into each of tf's Pi subagents: the tf_* tools, and the gh CLI refused.

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }], details: {} });

export default function agentTools(pi: ExtensionAPI) {
  pi.on("tool_call", event => {
    if (!isToolCallEventType("bash", event)) { return; }
    const reason = blockedCommand(event.input.command);
    if (reason) { return { block: true, reason }; }
  });
  for (const { name, description, promptSnippet, parameters, run } of agentToolList) {
    pi.registerTool({
      name,
      label: name,
      description,
      promptSnippet,
      parameters,
      execute: async (_id, params, _signal, _onUpdate, ctx) => text(await run(params as never, ctx.cwd)),
    });
  }
}
