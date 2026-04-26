import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const FAST_MCP_SERVER_PATH =
  process.env.FAST_MCP_SERVER_PATH ??
  "/home/claw/workspace/fast-mcp/dist/server.js";

const FAST_MCP_COMMAND = process.env.FAST_MCP_COMMAND ?? "node";

const SPEND_TOOLS = new Set(["fast_shop_create_order", "fast_wallet_send"]);
const CONFIRM_RE =
  /\b(yes|yep|yeah|confirm|confirmed|pay|proceed|authorize|authorised|authorized|do it|go ahead)\b/i;

export async function listToolSchemas(client: Client) {
  const { tools } = await client.listTools();
  return tools.map((t) => ({
    type: "function" as const,
    function: {
      name: t.name,
      description: t.description ?? "",
      parameters: t.inputSchema as Record<string, unknown>,
    },
  }));
}

export function extractToolText(result: {
  content?: Array<{ type?: string; text?: string }>;
}): string {
  const blocks = result.content ?? [];
  const parts: string[] = [];
  for (const b of blocks) {
    if (b.type === "text" && typeof b.text === "string") parts.push(b.text);
    else parts.push(JSON.stringify(b));
  }
  return parts.join("\n");
}

export async function callToolGated(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  lastUserText: string,
): Promise<string> {
  if (SPEND_TOOLS.has(name) && !CONFIRM_RE.test(lastUserText)) {
    console.warn(`[spend-gate] blocked ${name} — last user msg lacked confirmation`);
    return JSON.stringify({
      error: "spend_gate",
      message: `Refusing to call ${name}: the user has not given an explicit confirmation phrase in their most recent message. Ask the user to confirm with words like "yes", "confirm", "pay", "proceed", or "authorize" before retrying.`,
    });
  }
  try {
    const result = await client.callTool({ name, arguments: args });
    return extractToolText(result as { content?: Array<{ type?: string; text?: string }> });
  } catch (err) {
    return JSON.stringify({
      error: "tool_call_failed",
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function connectFastMcp(): Promise<Client> {
  const transport = new StdioClientTransport({
    command: FAST_MCP_COMMAND,
    args: [FAST_MCP_SERVER_PATH],
  });
  const client = new Client({ name: "photon-agent", version: "0.1.0" });
  await client.connect(transport);
  return client;
}

