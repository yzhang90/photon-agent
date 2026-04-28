import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { TSchema } from "@mariozechner/pi-ai";
import type { AgentTool, AgentToolResult } from "@mariozechner/pi-agent-core";

const FAST_MCP_SERVER_PATH =
  process.env.FAST_MCP_SERVER_PATH ??
  "/home/claw/workspace/fast-mcp/dist/server.js";

const FAST_MCP_COMMAND = process.env.FAST_MCP_COMMAND ?? "node";

export const SPEND_TOOLS = new Set([
  "fast_shop_create_order",
  "fast_wallet_send",
]);
export const CONFIRM_RE =
  /\b(yes|yep|yeah|confirm|confirmed|pay|proceed|authorize|authorised|authorized|do it|go ahead)\b/i;

// Wire-level token that pairs the runtime spend-gate hook with the system
// prompt's recovery rule. Renaming requires no other edits — both sites read
// from this constant.
export const SPEND_GATE_ERROR_CODE = "spend_gate";

// MCP's RequestOptions.timeout defaults to 60s. Spend tools poll the
// merchant until terminal state and can run longer than that, so bump
// the per-request timeout. Must stay above RUN_TIMEOUT_MS in agent.ts
// so the agent-level wall-clock is the binding upper bound — otherwise
// MCP would reject the call with a "timeout" error before the merchant
// has a chance to settle, and we'd lose the real toolResult.
export const SPEND_TOOL_REQUEST_TIMEOUT_MS = 180_000;

export function requestOptionsForTool(
  toolName: string,
  signal: AbortSignal,
): { signal?: AbortSignal; timeout?: number } {
  // Spend tools may have moved real money on the merchant side. We never
  // want abort to orphan an in-flight order, so we don't forward the
  // signal — let the call run to completion and surface the toolResult.
  if (SPEND_TOOLS.has(toolName)) {
    return { timeout: SPEND_TOOL_REQUEST_TIMEOUT_MS };
  }
  return { signal };
}

function extractToolText(result: {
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

export async function mcpToolsAsAgentTools(
  client: Client,
): Promise<AgentTool[]> {
  const { tools } = await client.listTools();
  return tools.map<AgentTool>((t) => ({
    name: t.name,
    label: t.name,
    description: t.description ?? "",
    parameters: t.inputSchema as unknown as TSchema,
    prepareArguments: (args) => args as Record<string, unknown>,
    execute: async (
      _toolCallId,
      params,
      signal,
    ): Promise<AgentToolResult<unknown>> => {
      try {
        const result = await client.callTool(
          {
            name: t.name,
            arguments: params as Record<string, unknown>,
          },
          undefined,
          requestOptionsForTool(t.name, signal ?? new AbortController().signal),
        );
        const text = extractToolText(
          result as { content?: Array<{ type?: string; text?: string }> },
        );
        return {
          content: [{ type: "text", text }],
          details: result,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                error: "tool_call_failed",
                message,
              }),
            },
          ],
          details: { error: message },
          isError: true,
        } as AgentToolResult<unknown> & { isError: true };
      }
    },
  }));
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
