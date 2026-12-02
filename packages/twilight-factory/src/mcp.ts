import { createInterface } from "node:readline";
import { agentToolList, blockedCommand } from "./tool-list.js";

// `tf mcp`: the tf_* tools as an MCP server over stdio, for the Claude Code sessions tf starts (claude-agents.ts).
// Each line on stdin is one JSON-RPC message, and each reply one line on stdout (MCP's stdio transport).

interface Request {
  id?: number | string;
  method: string;
  params?: { name?: string; arguments?: Record<string, unknown>; protocolVersion?: string };
}

const PROTOCOL = "2025-06-18";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const reply = async (request: Request, cwd: string, version: string): Promise<unknown> => {
  switch (request.method) {
    case "initialize":
      return {
        protocolVersion: request.params?.protocolVersion ?? PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: "tf", version },
      };
    case "tools/list":
      return { tools: agentToolList.map(({ name, description, parameters }) => ({ name, description, inputSchema: parameters })) };
    case "tools/call": {
      const tool = agentToolList.find(({ name }) => name === request.params?.name);
      if (!tool) { throw new Error(`no tool ${request.params?.name}`); }
      try {
        return { content: [{ type: "text", text: await tool.run((request.params?.arguments ?? {}) as never, cwd) }] };
      } catch (error) {
        return { content: [{ type: "text", text: message(error) }], isError: true };
      }
    }
    case "ping":
      return {};
    default:
      throw Object.assign(new Error(`method not found: ${request.method}`), { code: -32_601 });
  }
};

export const serveMcp = (cwd: string, version: string) => {
  const write = (body: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...body })}\n`);
  createInterface({ input: process.stdin }).on("line", line => {
    if (!line.trim()) { return; }
    let request: Request;
    try {
      request = JSON.parse(line) as Request;
    } catch {
      write({ id: null, error: { code: -32_700, message: "parse error" } });
      return;
    }
    // A notification gets no reply.
    if (request.id === undefined) { return; }
    const { id } = request;
    reply(request, cwd, version).then(
      result => write({ id, result }),
      (error: unknown) => write({ id, error: { code: (error as { code?: number }).code ?? -32_603, message: message(error) } }),
    );
  });
};

// `tf hook`: Claude Code's PreToolUse hook for Bash. Exit 2 refuses the call and shows stderr to the model.
export const bashHook = async () => {
  let input = "";
  for await (const chunk of process.stdin) { input += chunk; }
  const command = (JSON.parse(input || "{}") as { tool_input?: { command?: string } }).tool_input?.command ?? "";
  const reason = blockedCommand(command);
  if (reason) {
    process.stderr.write(reason);
    process.exitCode = 2;
  }
};
