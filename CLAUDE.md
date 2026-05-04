# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

Runtime is Bun >= 1.3. Bun loads `.env` automatically when run from the repo root, so both processes pick up the same file.

```bash
bun install                  # install deps
bun run typecheck            # bunx tsc --noEmit (no lint configured)

bun run start:backend        # backend HTTP server on $BACKEND_PORT (default 3000)
bun run dev:backend          # same, with --watch
bun run start:photon         # photon (iMessage) frontend
bun run dev:photon           # same, with --watch

bun test                     # all bun:test suites under tests/*.test.ts
bun test tests/auth.test.ts  # single file
bun test -t "spend-gate"     # filter by test name

bun run tests/smoke.ts       # end-to-end smoke against a running backend (needs BACKEND_API_KEY)
bun run tests/jailbreak.ts   # off-topic / jailbreak harness; calls OpenRouter directly with SYSTEM_PROMPT
```

There is no lint step. `*.test.ts` are unit tests; `smoke.ts` and `jailbreak.ts` are standalone scripts (not picked up by `bun test`).

## Architecture

Two separate processes that talk over HTTP. Keep them decoupled — the backend must work for any frontend that speaks the wire format.

```
iMessage ──► Photon frontend ──HTTP /chat──► Backend ──MCP stdio──► fast-mcp
            (frontends/photon)              (src/server.ts)              │
                                                                         └──► OpenRouter (LLM)
```

- **Backend** (`src/server.ts`) — Bun HTTP server. Runs the agent loop, owns conversation history, spawns and connects to `fast-mcp` over stdio at startup, calls an LLM through OpenRouter via `pi-ai` / `pi-agent-core`. Authenticates frontends with bearer tokens parsed from `BACKEND_API_KEYS` (`name:token,name:token`).
- **Photon frontend** (`frontends/photon/index.ts`) — Subscribes to inbound iMessage events through Spectrum, posts each message to the backend's `/chat`, and replies with the response.
- **Shared wire format** (`shared/wire.ts`) — `ChatRequest` / `ChatResponse`. Both sides import from here; do not duplicate the types.

`fast-mcp` is an external repo that the backend spawns as a child process. `FAST_MCP_SERVER_PATH` in `src/mcp.ts` defaults to a hardcoded local checkout; expect to override it via env in any non-developer environment.

### Identity and history

- Conversation key is `${source}:${senderId}` (e.g. `imessage:+15551234`). Reusing it preserves history; changing either part starts a fresh thread.
- `InMemoryHistoryStore` (`src/store.ts`) is process-local and not durable — restarting the backend wipes all conversations. The interface is in place so a persistent store can drop in without changing call sites.
- `truncateHistory` (`src/history.ts`) caps history at `MAX_TURNS` (30) but **must drop leading non-user messages**. A `toolResult` or assistant `tool_use` at index 0 with no preceding `tool_use` causes Anthropic to reject the request (`messages.0.content.0: unexpected tool_use_id …`). Any new truncation logic must preserve this invariant.

### Spend gate (the most load-bearing safety mechanism)

Two layers, both in `src/agent.ts` and `src/mcp.ts`:

1. **System-prompt rule** in `SYSTEM_PROMPT`: model must ask for confirmation before calling `fast_shop_create_order`.
2. **Runtime hook** in `agent.ts`'s `beforeToolCall`: if a tool in `SPEND_TOOLS` is invoked without a `CONFIRM_RE` match in the user's most recent message, the call is blocked, the spend tools are stripped from the running `Agent` context (so the model can't retry inside this run), and the model gets a synthetic error with code `SPEND_GATE_ERROR_CODE` ("spend_gate"). A fresh `Agent` is constructed on the next `runAgent()` call, which re-reads the full tool list — so confirmation in the user's next message restores access automatically.

Adding a new spending tool means **adding it to `SPEND_TOOLS`** in `src/mcp.ts`. Anything not in that set bypasses the gate.

### Timeouts (don't reorder these without thinking)

- `RUN_TIMEOUT_MS` in `src/agent.ts` (120s): wall-clock budget for one `runAgent` call. On timeout, `agent.abort()` is called.
- `SPEND_TOOL_REQUEST_TIMEOUT_MS` in `src/mcp.ts` (180s): per-request MCP timeout for spend tools, which poll the merchant until terminal state.
- Invariant: `SPEND_TOOL_REQUEST_TIMEOUT_MS > RUN_TIMEOUT_MS`. The agent-level wall-clock must be the binding upper bound. If MCP's per-request timeout fires first, it rejects with a transport "timeout" error and the real `toolResult` (which may reflect a successfully placed order) is lost.
- `requestOptionsForTool` does **not** forward the abort signal for spend tools — orphaning a half-placed order is worse than a long-running call. The agent-level abort is the only way these tools get cancelled, and they're given enough time to settle.

### Aborted spend recovery

`chooseReply` returns `ABORTED_SPEND_REPLY` only when (a) the assistant produced no text, (b) the run was aborted, and (c) a spend tool actually ran successfully (`spendToolInvoked`). A spend-gate block or a transport error must **not** flip `spendToolInvoked` — otherwise the user gets a "check the status of your order" message for an order that never reached the merchant. The `tool_execution_end` listener gates on `!event.isError` for this reason.

### Output format

Replies are plain text only — they go through iMessage where markdown does not render. The system prompt forbids asterisks, hashes, backticks, bracket links, and bullet markers. If you change the prompt, preserve this rule.

## Conventions

- TypeScript strict mode, ESM only, `verbatimModuleSyntax: true` — use `import type` for type-only imports.
- The backend exits at startup if `OPENROUTER_API_KEY` is missing and warns (but doesn't exit) if `BACKEND_API_KEYS` is empty (every `/chat` then 401s).
- The MCP SDK has no liveness probe; `/health` reports `mcp: "connected"` if the startup connect promise resolved. Treat it as a smoke check, not a real liveness signal.
- Model id (`BACKEND_MODEL`, default `anthropic/claude-sonnet-4.6`) is cast through `pi-ai`'s `getModel` literal-string union — an unrecognized value throws at startup, which is the intended behavior.
