import { connectFastMcp } from "./mcp";
import { runAgent, type ChatTurn } from "./agent";
import { truncateHistory } from "./history";
import { InMemoryHistoryStore } from "./store";
import { getAuthorizedFrontend, parseApiKeys } from "./auth";
import type { ChatRequest, ChatResponse } from "../shared/wire";

const MAX_TURNS = 30;

const port = Number.parseInt(process.env.BACKEND_PORT ?? "3000", 10);
const apiKeys = parseApiKeys(process.env.BACKEND_API_KEYS ?? "");
const openrouterApiKey = process.env.OPENROUTER_API_KEY;

if (!openrouterApiKey) {
  console.error("Missing OPENROUTER_API_KEY in environment");
  process.exit(1);
}

if (apiKeys.size === 0) {
  console.warn(
    "BACKEND_API_KEYS is empty or unset — every /chat request will be rejected with 401",
  );
}

const mcp = await connectFastMcp();
console.log("connected to fast-mcp");

const store = new InMemoryHistoryStore();

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function isValidChatRequest(body: unknown): body is ChatRequest {
  if (typeof body !== "object" || body === null) return false;
  const r = body as Record<string, unknown>;
  return (
    typeof r.source === "string" && r.source.length > 0 &&
    typeof r.senderId === "string" && r.senderId.length > 0 &&
    typeof r.text === "string" && r.text.length > 0
  );
}

async function handleChat(req: Request, frontend: string): Promise<Response> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonResponse(400, {
      ok: false,
      error: "invalid_request",
    } satisfies ChatResponse);
  }
  if (!isValidChatRequest(body)) {
    return jsonResponse(400, {
      ok: false,
      error: "invalid_request",
    } satisfies ChatResponse);
  }

  const identityKey = `${body.source}:${body.senderId}`;
  console.log(`[${identityKey}] (via ${frontend}) user: ${body.text}`);

  try {
    const turns: ChatTurn[] = await store.get(identityKey);
    const { reply, appended } = await runAgent(turns, mcp, identityKey, body.text);
    turns.push(...appended);
    const finalTurns =
      turns.length > MAX_TURNS ? truncateHistory(turns, MAX_TURNS) : turns;
    await store.set(identityKey, finalTurns);
    const replyText = reply || "(no reply)";
    return jsonResponse(200, {
      ok: true,
      reply: replyText,
    } satisfies ChatResponse);
  } catch (err) {
    console.error(`[${identityKey}] agent failed:`, err);
    const anyErr = err as { error?: unknown };
    if (anyErr?.error) {
      console.error(
        `[${identityKey}] agent failed (provider detail):`,
        JSON.stringify(anyErr.error, null, 2),
      );
    }
    return jsonResponse(500, {
      ok: false,
      error: "internal_error",
    } satisfies ChatResponse);
  }
}

function handleHealth(): Response {
  // The MCP SDK doesn't expose a liveness check; treat "connected" as
  // "the connection promise resolved at startup", which is all we have
  // for v1. If MCP drops mid-process the field will lie until a future
  // request fails — accept that for now.
  return jsonResponse(200, { ok: true, mcp: "connected" });
}

const server = Bun.serve({
  port,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/health" && req.method === "GET") {
      return handleHealth();
    }
    if (url.pathname === "/chat" && req.method === "POST") {
      const frontend = getAuthorizedFrontend(req, apiKeys);
      if (!frontend) {
        return jsonResponse(401, {
          ok: false,
          error: "unauthorized",
        } satisfies ChatResponse);
      }
      return handleChat(req, frontend);
    }
    return new Response("Not Found", { status: 404 });
  },
});

console.log(`backend listening on http://localhost:${server.port}`);
