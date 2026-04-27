# pi-mono refactor — spike results

**Branch:** `spike/pi-mono`
**Date:** 2026-04-28
**Goal:** Decide whether to refactor `photon-agent` onto `@mariozechner/pi-mono`'s
agent + LLM packages.

## Recommendation

**Soft go.** pi-mono works and the result is modestly cleaner, but the win is
small for a codebase this size and the package landscape has sharp edges. If
we expect the agent to grow (multi-tool flows, streaming UI, queue-based
steering) it's worth the swap. If photon-agent stays this small, the
hand-rolled loop is fine.

## What changed in the spike

| File | LOC (master → spike) | Notes |
|---|---|---|
| `src/agent.ts` | 143 → 148 | Hand-rolled tool loop replaced with `Agent` + `subscribe` + `beforeToolCall`. Slightly longer because the user-message threading (Agent re-adds it) needs a small workaround. |
| `src/mcp.ts` | 71 → 85 | Adds `mcpToolsAsAgentTools` shim. Removes `callToolGated` (spend gate moved to `beforeToolCall` hook). Removes `listToolSchemas`. |
| `index.ts` | 70 → 74 | Per-sender history is `AgentMessage[]`. Push needs `timestamp: Date.now()`. |
| `package.json` | +2 | `@mariozechner/pi-ai`, `@mariozechner/pi-agent-core`. `openai` kept for `tests/jailbreak.ts` (could be migrated separately). |

Total: **+148 / −123**, net **+25 LOC**. Not a shrink — but the structure is
better factored: the spend gate is a typed hook, logging is a subscriber, and
tool execution is owned by the framework.

## Validation

- `bunx tsc --noEmit` — clean.
- `bun run tests/jailbreak.ts` — 12/12 pass (system prompt unchanged).
- `bun run tests/smoke.ts` — three-turn conversation through the MCP shim:
  search → ask-to-order (agent gathers missing info) → "yes confirm" (agent
  still gathers info, never reaches the spend tool). Real OpenRouter Sonnet
  4.6 calls, real tool dispatch, real plain-text replies. Cost: ~$0.04 per
  full run.

The spend gate didn't fire in the smoke test because the model correctly
gathered required info before attempting an order. The hook is wired via
`beforeToolCall` and reproduces the same JSON error payload the prompt
expects, so the agent will still recover when it does fire.

## Sharp edges encountered

1. **Wrong package on npm.** The README and pi-mono source call the package
   `pi-agent-core`, but `@mariozechner/pi-agent` (no `-core`) also exists on
   npm at version 0.9.0 and is **stale** (built against pi-ai 0.9.4 while
   latest pi-ai is 0.70.5). The fresh package is `@mariozechner/pi-agent-core`,
   versioned in lockstep with pi-ai. Cost ~20 min to discover.
2. **TypeBox vs JSON Schema.** `AgentTool.parameters` is typed as TypeBox
   `TSchema`, but TypeBox schemas *are* JSON Schemas in shape. Passing MCP's
   `inputSchema` directly with an `as unknown as TSchema` cast works at
   runtime. No runtime conversion needed.
3. **`agent.prompt()` re-adds the user message.** The natural pattern in our
   `index.ts` was: caller pushes the user turn, then calls `runAgent`. With
   pi-agent, `agent.state.messages` should *not* already include the trailing
   user message because `prompt()` will append it. The wrapper trims and
   re-adds — a small but real bookkeeping wart.
4. **API key resolution.** `getApiKey: (provider) => process.env.OPENROUTER_API_KEY`
   works but the per-provider callback design assumes a multi-provider deployment;
   our single-provider case feels over-abstracted for what reduces to a string.
5. **Models registry already knew Sonnet 4.6** under `openrouter`. Good sign
   that pi-ai stays current with model releases.

## What got cleaner

- **Spend gate** is now a typed `beforeToolCall` hook with structured `block`
  + `reason` semantics. The prompt rule and the runtime gate live next to each
  other in `agent.ts`.
- **Logging** decouples from tool execution. We `subscribe()` to events
  (`tool_execution_start`, `tool_execution_end`, `turn_start`) instead of
  threading `console.log` calls through the loop body.
- **Per-call usage/cost** is on every assistant message (`message.usage.cost`).
  Free observability that we'd otherwise build.
- **No more hand-rolled tool-call dispatch.** The framework owns the
  iteration cap, tool argument parsing, message ordering, and OpenAI/Anthropic
  schema differences.

## What got worse / unchanged

- **Net LOC up.** Most of the increase is in the MCP shim and the
  user-message workaround. Small codebase = framework overhead is visible.
- **Two new dependencies** for a tool that was 5 lines of OpenAI SDK + 70
  lines of loop. Justified only if we'll exercise the framework's other
  features (steering, follow-up, abort, multi-turn UI streaming).
- **`openai` dep stays** until we migrate the jailbreak harness to pi-ai
  (one afternoon, not blocking).

## Decision

If this branch ships, follow-ups:
- Migrate `tests/jailbreak.ts` to pi-ai's `complete()` and drop `openai`.
- Consider lifting `MAX_TURNS` history-trim into a `transformContext` hook so
  pruning is part of the agent config rather than the iMessage glue.
- Document the `pi-agent-core` vs `pi-agent` package gotcha somewhere visible.

If this branch is scrapped, keep:
- The `SYSTEM_PROMPT` export and `tests/jailbreak.ts` harness from `master`.

The branch is safe to merge or to leave parked while we decide.
