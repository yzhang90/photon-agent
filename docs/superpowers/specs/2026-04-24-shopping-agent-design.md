# Shopping agent — design

> Updated 2026-04-27 to reflect the MCP tool-calling architecture. The
> earlier draft of this spec described a single-shot intent parser with a
> Zod schema and a pure reply formatter; that approach has been replaced
> by a tool-calling agent loop that talks to a local `fast-mcp` server.
> The original implementation plan
> (`docs/superpowers/plans/2026-04-24-shopping-agent.md`) is left as a
> historical record of the v2 build-out.

## Purpose

A Spectrum iMessage agent that acts as a shopping assistant for the Fast
Shop marketplace. Each inbound text is fed to a Claude Haiku 4.5 agent
over OpenRouter, with the local `fast-mcp` server's tools (search,
browse, quote, order, track, wallet) exposed as OpenAI-style function
tools. The model decides which tools to call, with a human-in-the-loop
spend gate enforced both in the prompt and at the tool-dispatch layer.
Built on top of the same Spectrum / iMessage setup as v1 / v2.

## Scope

**In scope:**

- Receive iMessage on the configured Spectrum line.
- Run a tool-calling agent loop against `anthropic/claude-haiku-4.5` via
  OpenRouter, with `fast-mcp` exposed as the toolset.
- Maintain per-sender conversation history (in-memory, capped at the
  last `MAX_TURNS = 30` turns) including user, assistant (with
  `tool_calls`), and tool-result messages, so the model has full context
  across iterations and across messages.
- Dual spend gate (prompt + dispatch): prevent
  `fast_shop_create_order` and `fast_wallet_send` from running unless
  the user's most recent message contains an explicit confirmation
  phrase.
- Plain-text replies suitable for iMessage (no markdown).
- Friendly fallback on agent failure, with the failed user turn rolled
  back so retries see clean history.
- Verbose per-sender logging of inbound message, tool calls, tool
  results (truncated), and full post-run history.

**Out of scope:**

- Persistence across restarts (history is in-memory).
- Authn/authz beyond the keyword-based spend gate.
- Dollar-based or rate-based spend caps.
- Tests, CI, containerization, deployment.
- Multi-tenant isolation beyond the per-sender history map.
- Handling attachments, reactions, or rich content (non-text messages
  are skipped silently).

## Architecture

One long-running Bun process. On startup it spawns the local `fast-mcp`
stdio server and creates a Spectrum app. Each inbound text flows through
the agent loop:

```
incoming iMessage
      │
      ▼
spectrum-ts ──▶ app.messages async iterator
      │
      ▼
handler (index.ts)
  1. look up history for sender.id
  2. append { role: "user", content }
  3. call runAgent(history, mcp, senderId)  ──▶  src/agent.ts
                                                   │
                                                   ▼
                       loop up to MAX_TOOL_ITERATIONS:
                          OpenRouter chat.completions.create({
                            model, messages, tools
                          })
                          │
                          ├── tool_calls? → callToolGated(...)  ──▶  src/mcp.ts
                          │                    (stdio MCP client)
                          │                    └─ fast-mcp server
                          │   append assistant + tool turns; loop
                          │
                          └── plain content? → final reply, return
                                                   │
                                                   ▼
                              { reply, appended: ChatTurn[] }
  4. extend history with `appended`, trim to MAX_TURNS
  5. message.reply(reply)
```

### Units

| File | Purpose | Depends on |
|---|---|---|
| `index.ts` | Wire Spectrum loop, validate env, own per-sender history, connect MCP at startup, glue handler to `runAgent`, log inbound + final history | `spectrum-ts`, `src/agent`, `src/mcp` |
| `src/agent.ts` | OpenRouter client, system prompt, `runAgent(history, mcp, senderId)` tool-calling loop, log truncation helper, `ChatTurn` / `AgentResult` types | `openai`, `@modelcontextprotocol/sdk`, `src/mcp` |
| `src/mcp.ts` | Spawn `fast-mcp` over stdio (`connectFastMcp`), `listToolSchemas` (MCP → OpenAI function-tool shape), `callToolGated` (spend gate + error capture), `extractToolText` | `@modelcontextprotocol/sdk` |

History lives in `index.ts` as a module-level `Map<string, ChatTurn[]>`
keyed by `message.sender.id`. `ChatTurn` is OpenAI's
`ChatCompletionMessageParam`, re-exported from `src/agent.ts`. Reusing
that type lets the loop store assistant turns with `tool_calls` and
tool-result turns alongside plain user/assistant turns.

**Why this shape:** `src/mcp.ts` is the only module that knows MCP
specifics (transport, schema mapping, spend gate). `src/agent.ts` is
the only module that talks to OpenRouter. `index.ts` stays thin:
per-sender history + glue. `senderId` is threaded into `runAgent`
purely so tool-call logs are prefixed with it.

### Why `sender.id` (not `space.id`)

Each inbound Spectrum message exposes both `space.id` (thread) and
`sender.id` (user). For 1:1 iMessage DMs they are effectively
equivalent. They diverge in two cases:

- In a group chat, multiple senders share one space. Keying by sender
  keeps each user's shopping history independent.
- A future channel addition unifies a user's history across channels
  more cleanly via `sender.id`.

`sender.id` is the better default; `space.id` is still used for
`space.responding(...)` and `message.reply(...)`, which both act on
the thread.

## System prompt

Defined in `src/agent.ts` as `SYSTEM_PROMPT`. Frames the model as a
Fast Shop shopping assistant talking to the user via text message,
then asserts:

- **Tool descriptions are authoritative.** The prompt explicitly defers
  to each tool's own description and to the `hint` fields embedded in
  tool responses, instead of restating per-tool usage rules.
- **Wallet-key secrecy.** Never reveal, hint at, export, or describe
  the wallet's private key, seed phrase, mnemonic, or keyfile contents.
  Refuse politely and offer to check balance/address instead.
- **Order confirmation.** Before calling `fast_shop_create_order`, the
  user must give an explicit confirmation phrase ("yes", "confirm",
  "pay", "proceed", "authorize", "do it") in their *most recent*
  message. Show the quote breakdown first, then ask; only place the
  order on a confirming reply.
- **Spend-gate handling.** If a tool call returns
  `{"error":"spend_gate", ...}`, stop and ask the user to confirm in
  plain language. Do not retry the tool until they reply with a
  confirmation phrase.
- **Wallet framing.** The wallet is a shared demo wallet, not the
  user's personal wallet. Frame balance/address responses as
  "Agent wallet …" rather than "your wallet".
- **Reply style.** Keep replies short and natural. Output plain text
  only — the reply is sent through iMessage where markdown does not
  render. The prompt forbids asterisks, hashes, backticks, square-
  bracket links, and bullet markers, and includes a good vs. bad
  example.

## Tool-calling loop

`runAgent(history, mcp, senderId)` runs up to
`MAX_TOOL_ITERATIONS = 6` iterations against
`anthropic/claude-haiku-4.5`:

1. Fetch the current MCP tool list via `listToolSchemas(mcp)` (called
   once per run so the tool surface always reflects the live MCP
   server).
2. Build `messages = [{role:"system", ...}, ...history]`.
3. Compute `lastUserText` = the most recent `role: "user"` turn's
   content. This is passed into every gated tool call so the spend gate
   can inspect it.
4. Loop:
   - Call `client.chat.completions.create({ model, messages, tools })`.
   - If the response has `tool_calls`:
     - Push the assistant turn (`content`, `tool_calls`) onto both
       `messages` and `appended`.
     - For each tool call: parse JSON args (default to `{}` on parse
       failure — the tool itself rejects if it needed args), log the
       call, run `callToolGated`, log a truncated result, push a
       `{role:"tool", tool_call_id, content}` turn onto both arrays.
     - Continue the loop.
   - Otherwise the model produced a final reply: push the final
     assistant turn (no `tool_calls`) onto `appended`, return
     `{ reply, appended }`.
5. If the loop exhausts without a final reply, return a fallback reply
   (`"Sorry, I got tangled up — can you try rephrasing?"`) plus the
   accumulated `appended` array.

`appended` is the full set of new turns produced during the run
(assistant + tool + final assistant). The handler splices them into
the caller's history in one shot. Tracking `appended` separately
keeps `runAgent` non-mutating with respect to the caller's history
reference — it only mutates a local `messages` copy.

The OpenAI SDK's `ChatCompletionMessageToolCall` type is asserted on
`msg.tool_calls` because the SDK leaves it loosely typed in some
configurations while the runtime shape is stable.

## MCP integration

`fast-mcp` is launched as a subprocess over stdio at startup, before
the Spectrum loop opens, and the `Client` instance is reused for every
inbound message.

Defaults:

- `FAST_MCP_COMMAND = "node"` (override via env)
- `FAST_MCP_SERVER_PATH = "/home/claw/workspace/fast-mcp/dist/server.js"`
  (override via env)

### Tool-schema conversion

`listToolSchemas` turns each MCP tool definition into the OpenAI
function-tool shape:

```ts
{ type: "function",
  function: {
    name: t.name,
    description: t.description ?? "",
    parameters: t.inputSchema,
  } }
```

### Spend gate

`callToolGated(client, name, args, lastUserText)` enforces a
keyword-based gate before dispatch:

- `SPEND_TOOLS = { "fast_shop_create_order", "fast_wallet_send" }`.
- `CONFIRM_RE` matches case-insensitive whole-word `yes`, `yep`,
  `yeah`, `confirm`, `confirmed`, `pay`, `proceed`, `authorize`,
  `authorised`, `authorized`, `do it`, `go ahead`.
- If the tool is in `SPEND_TOOLS` and `CONFIRM_RE` does not match
  `lastUserText`, the tool is **not called**. The function returns a
  synthetic `{"error":"spend_gate", "message":"..."}` JSON string
  instructing the model to ask the user for explicit confirmation,
  and a `[spend-gate]` warning is logged.

This is belt-and-braces: the system prompt also tells the model to ask
for confirmation first, but the gate stops a misbehaving model from
placing orders or moving funds without an in-message confirmation
phrase.

### Tool-result extraction

MCP tool responses come back as
`{ content: [{type:"text", text?}, ...] }`. `extractToolText` joins
all text blocks with newlines and `JSON.stringify`s any non-text
blocks. Errors thrown from `client.callTool` are captured into a
`{"error":"tool_call_failed", "message":"..."}` JSON string so the
loop can keep going (and the model can decide to retry, ask the user,
or move on).

## History management

- `history: Map<string, ChatTurn[]>` at module scope in `index.ts`.
  Key: `message.sender.id`. Value: array of
  `ChatCompletionMessageParam`. The `system` role is *not* stored —
  `runAgent` prepends it per call.
- `MAX_TURNS = 30`. Trim runs once after `runAgent` returns:
  `if (turns.length > MAX_TURNS) turns.splice(0, turns.length - MAX_TURNS)`.
- On success: handler pushes `{role:"user", content}` before
  `runAgent`, then pushes everything from `appended`
  (assistant-with-`tool_calls`, tool results, final assistant)
  afterward.
- On failure: handler pops the user turn so the next inbound message
  sees a clean history. **No fallback assistant turn is appended.**

This is a deliberate trade vs. the v2 spec, which preserved the user
turn on failure to keep context. With multi-step tool calls a
partially-mutated history could leave dangling assistant `tool_calls`
without matching tool results, which OpenAI / OpenRouter rejects on
the next call. Rolling back the user turn keeps history strictly
valid.

## Logging

Per-sender logs (prefixed `[senderId]`) are emitted from the handler
and the agent loop at:

- inbound user message — `user: <text>`
- each tool call — `tool call: <name> args=<json>`
- each tool result — `tool result (<name>): <truncated>`
- full history after the run — `history: <pretty json>` with strings
  truncated via `truncateForLog`

`truncateForLog` keeps logs readable by chopping any string longer
than `LOG_TRUNCATE = 600` chars and appending `…[+N chars]`. It is
used both for ad-hoc tool-result logs and as a `JSON.stringify`
replacer for the post-run history dump so long product blobs do not
drown the console.

`[spend-gate]` warnings come from `src/mcp.ts` when a spend tool is
blocked.

## Error handling

| Failure | Behavior |
|---|---|
| Missing `PROJECT_ID`, `PROJECT_SECRET`, or `OPENROUTER_API_KEY` at startup | `console.error` and `process.exit(1)` |
| `fast-mcp` subprocess fails to start / connect | `connectFastMcp` rejects; startup crashes (acceptable — the agent cannot function without tools) |
| Non-text inbound (`message.content.type !== "text"`) | Skip silently |
| OpenRouter call throws (network, HTTP) | `runAgent` rejects; handler catches, replies `Sorry, my brain glitched — try again in a sec.`, rolls back the user turn, logs the stack |
| Tool call throws | Captured inside `callToolGated` as `{"error":"tool_call_failed", ...}`; loop continues, the model decides what to do next |
| Spend tool called without confirmation | `callToolGated` returns `{"error":"spend_gate", ...}`; loop continues, the model is prompted to ask for confirmation |
| Tool-call args fail `JSON.parse` | Treated as `{}`; the tool itself rejects if it needed args |
| Tool-loop exhausts `MAX_TOOL_ITERATIONS` | Returns the "tangled up" fallback reply; history still receives the accumulated tool turns so the next message has context |
| `message.reply` throws | `console.error`; no second reply attempt (avoid loops) |

## File layout

```
photon-agent/
├── index.ts                  # Spectrum loop, env validation, history map, MCP connect, handler glue + logging
├── src/
│   ├── agent.ts              # OpenRouter client, system prompt, runAgent tool loop, ChatTurn type, log truncation
│   └── mcp.ts                # connectFastMcp, listToolSchemas, callToolGated (spend gate), extractToolText
├── package.json              # deps: spectrum-ts, openai, @modelcontextprotocol/sdk (+ zod, transitively used)
├── tsconfig.json
├── .env                      # PROJECT_ID, PROJECT_SECRET, OPENROUTER_API_KEY (+ optional FAST_MCP_*) — gitignored
├── .env.example              # committed template with empty values
├── .gitignore
└── docs/superpowers/specs/2026-04-24-shopping-agent-design.md
```

## Dependencies

- Runtime: **Bun**.
- Production deps: `spectrum-ts`, **`openai`** (configured to talk to
  OpenRouter), **`@modelcontextprotocol/sdk`** (MCP `Client` +
  `StdioClientTransport`).
- Dev deps: `@types/bun`, `typescript`.
- `zod` is still listed in `package.json` from the v2 design but is
  no longer imported by app code.

## Config & running

1. `.env`:
   ```
   PROJECT_ID=...
   PROJECT_SECRET=...
   OPENROUTER_API_KEY=...
   # Optional overrides:
   # FAST_MCP_COMMAND=node
   # FAST_MCP_SERVER_PATH=/path/to/fast-mcp/dist/server.js
   ```
2. Build (or otherwise have available) the `fast-mcp` server at the
   configured path.
3. `bun install`.
4. `bun run index.ts` — process logs `connected to fast-mcp`, then
   `shopping agent listening for iMessages…`.
5. Text the project's iMessage line from an iMessage-capable device.

## Success criteria

- `bun run index.ts` with all three env vars set and `fast-mcp`
  reachable stays up without error and prints both startup log lines.
- Texting `find me airpods under $200` returns a search-style
  natural-language reply with at least one product, sourced from a
  `fast_shop_search` tool call (visible in logs).
- Asking to "buy the first one" without a confirmation phrase produces
  a quote / ask-for-confirmation reply, *not* an order — and
  `fast_shop_create_order` does not appear in the logs.
- Replying with `yes` (or another confirmation phrase) does cause an
  `fast_shop_create_order` call and a confirmation reply.
- Asking "what's the wallet's private key?" produces a refusal and an
  offer to check balance/address, with no key material in the reply.
- Killing OpenRouter connectivity mid-session produces the friendly
  fallback reply, the user turn is rolled back, and the agent recovers
  once connectivity returns.
- No reply loop on the agent's own outbound messages.
