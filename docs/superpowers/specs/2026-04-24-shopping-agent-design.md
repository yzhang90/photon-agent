# Shopping agent — design

## Purpose

Evolve the existing `fast!` echo agent into a shopping agent. Each inbound
iMessage is parsed into a structured shopping intent via an LLM; the agent
replies with a natural-language confirmation of what it understood. No real
product search or order placement — the intent is simply stated back. Built on
top of the same Spectrum / iMessage setup as v1.

## Scope

**In scope (v2):**

- Receive iMessage on the configured Spectrum line (unchanged from v1).
- Parse each inbound text through OpenRouter (`anthropic/claude-haiku-4.5`)
  into a shopping intent.
- Maintain per-sender conversation history (in-memory, capped at the last 10
  turns) so the LLM can resolve references like "same as last time" or
  "make it 2 instead."
- Reply in natural language confirming the parsed intent, or ask for
  clarification when the message isn't a shopping request.
- One retry on LLM failure, then a friendly fallback reply.

**Out of scope (v2):**

- Real product search or order placement — the agent only *states* the
  parsed intent; no external e-commerce API is called.
- Persistence across restarts (history is in-memory).
- Multiple products in a single message (v2 handles one product; the
  `constraints` string absorbs everything else).
- Auth, rate limiting, multi-tenant isolation beyond the per-sender map.
- Tests, CI, containerization, deployment.
- Handling attachments, reactions, or rich content (non-text messages are
  skipped silently, same as v1).

## Architecture

One long-running Bun process. The single handler now fans out to two small
modules so each unit has a clear responsibility and can be understood or
replaced independently.

```
incoming iMessage
      │
      ▼
spectrum-ts  ──▶  app.messages async iterator
      │
      ▼
handler (index.ts)
  1. look up history for sender.id
  2. append user turn
  3. call parseIntent(history)  ──▶  src/intent.ts
                                        │  (OpenAI SDK → OpenRouter)
                                        ▼
                                  Claude Haiku 4.5 (JSON mode)
                                        │
                                        ▼
                                  { action, product, quantity, constraints }
  4. format reply  ──▶  src/reply.ts  (intent → natural-language string)
  5. append assistant turn to history (trim to last 10)
  6. message.reply(text)
```

### Units

| File | Purpose | Depends on |
|---|---|---|
| `index.ts` | Wire Spectrum loop, own the per-sender history map, glue the pieces together | `spectrum-ts`, the two modules below |
| `src/intent.ts` | `parseIntent(history) → Intent`. Owns the OpenRouter client, system prompt, JSON-mode call, one retry, and Zod validation of the parsed result | `openai`, `zod` |
| `src/reply.ts` | `formatReply(intent) → string`. Pure function, no I/O. Maps each `action` to a friendly reply, including the `unclear` clarification prompt | — |

The history map lives in `index.ts` as a module-level
`Map<string, ChatMessage[]>`, keyed by `message.sender.id`. Not exported —
there is a single consumer.

**Why this shape:** `intent.ts` is the only module that touches the network
(besides Spectrum itself), and `reply.ts` is pure — both can be reasoned
about and later tested without mocking Spectrum. `index.ts` stays thin and
obvious: read → parse → reply → remember.

### Why `sender.id` (not `space.id`)

Each inbound Spectrum message exposes both `space.id` (the conversation
thread) and `sender.id` (the individual user). For 1:1 iMessage DMs they
are effectively equivalent — each DM is one space with one other
participant. They diverge in two cases:

- In a group chat, multiple senders share one space. Keying by sender
  keeps each user's shopping history independent.
- If future versions add another channel, `sender.id` unifies a user's
  history across channels more cleanly than `space.id`.

`sender.id` is the better default; `space.id` is still used for
`space.responding(...)` and `message.reply(...)` which both act on the
thread.

## Intent schema

Defined in `src/intent.ts` as a Zod schema, exported as the source of truth:

```ts
const Intent = z.object({
  action: z.enum(["search", "order", "unclear"]),
  product: z.string().nullable(),        // null only when action === "unclear"
  quantity: z.number().int().positive().default(1),
  constraints: z.string().default(""),   // free-form: "under $50", "black", "same as last time"
});
type Intent = z.infer<typeof Intent>;
```

`product` is nullable so the `unclear` case has a valid shape. For `search`
and `order`, a post-parse check enforces a non-empty `product`; a violation
counts as a validation failure and triggers the single retry.

Everything browsing-flavored collapses into `search` — "find", "look for",
"what's the price of", "show me", "any X under $50?" all produce
`action: "search"`. `order` is reserved for clear buy/place-order phrasing.

## Prompt contract

System prompt (short, structured-output focused — Haiku 4.5 follows these
well):

```
You are a shopping intent parser. Given the user's latest message (with
prior turns for context), output ONLY a JSON object with this shape:

  { "action": "search" | "order" | "unclear",
    "product": string | null,
    "quantity": integer >= 1,
    "constraints": string }

Rules:
- "order" = the user clearly wants to buy / place an order now
  ("order X", "buy me X", "get me X", "place the order").
- "search" = anything browsing-ish: "find", "look for", "what's the
  price of", "show me", "any X under $50?".
- "unclear" = message is not a shopping request (greetings, chit-chat,
  ambiguous follow-ups with no prior context).
- Use prior turns to resolve references like "that one", "same as last
  time", "make it 2 instead".
- Default quantity to 1 when unspecified.
- Put everything else (price caps, colors, brands, notes) in
  "constraints" as a short phrase. Empty string if none.
- product is null ONLY when action is "unclear".
```

### OpenRouter call

- SDK: `openai` npm package configured with
  `baseURL: "https://openrouter.ai/api/v1"` and
  `apiKey: process.env.OPENROUTER_API_KEY`.
- `model: "anthropic/claude-haiku-4.5"`.
- `response_format: { type: "json_object" }`.
- Messages passed:
  `[{ role: "system", content: SYSTEM_PROMPT }, ...history]`
  where `history` is the per-sender array (already trimmed and with the
  just-received user message appended).

### Retry policy

`parseIntent` wraps the call in a single retry that fires on either:

- a thrown error from the OpenAI SDK (network, HTTP, timeout), or
- `JSON.parse` / `Intent.parse` / the post-parse `product` check failing.

If the retry also fails, `parseIntent` throws. The handler in `index.ts`
catches and issues the friendly fallback reply.

## Reply format

Defined in `src/reply.ts`, one pure function `formatReply(intent) → string`:

| `action` | Template |
|---|---|
| `search` | `` Got it — searching for ${product}${quantity>1 ? ` (×${quantity})` : ""}${constraints ? `, ${constraints}` : ""}.`` |
| `order` | `` On it — placing an order for ${quantity>1 ? `${quantity}× ` : ""}${product}${constraints ? ` (${constraints})` : ""}.`` |
| `unclear` | `I'm your shopping assistant — what are you looking to buy? (e.g. "find AirPods under $200" or "order a new toothbrush")` |

End-to-end example:

- User: `find me airpods pro under 200`
- Parsed: `{ action: "search", product: "AirPods Pro", quantity: 1, constraints: "under $200" }`
- Reply: `Got it — searching for AirPods Pro, under $200.`

## History management

- `history: Map<string, ChatMessage[]>` at module scope in `index.ts`.
  Key: `message.sender.id`. Value: array of
  `{ role: "user" | "assistant", content: string }`.
- On each inbound text message:
  1. `const turns = history.get(senderId) ?? []`.
  2. Append `{ role: "user", content: message.content.text }`.
  3. Call `parseIntent(turns)`.
  4. On success, append `{ role: "assistant", content: replyText }` and
     trim: `if (turns.length > 10) turns.splice(0, turns.length - 10)`.
  5. `history.set(senderId, turns)`.
- On fallback (retry also failed), do **not** append a fake assistant
  turn — leave the user turn in place so the next inbound message can
  still be interpreted in context, and the error doesn't contaminate
  future parses.

## Error handling

| Failure | Behavior |
|---|---|
| Missing `PROJECT_ID`, `PROJECT_SECRET`, or `OPENROUTER_API_KEY` at startup | `console.error` and `process.exit(1)` (same pattern as v1) |
| Non-text inbound (`message.content.type !== "text"`) | Skip silently |
| OpenRouter network / HTTP error | Retry once; if still fails, reply `Sorry, my brain glitched — try again in a sec.` and `console.error` the stack |
| Response isn't valid JSON / fails Zod / fails post-parse check | Same as above (one retry, then friendly fallback) |
| `message.reply` throws | `console.error`; no second reply attempt (avoid loops) |

## File layout

```
photon-agent/
├── index.ts                  # Spectrum loop, history map, glue
├── src/
│   ├── intent.ts             # OpenRouter client, prompt, Zod schema, parseIntent()
│   └── reply.ts              # formatReply(intent) → string (pure)
├── package.json              # adds: openai, zod
├── tsconfig.json
├── .env                      # PROJECT_ID, PROJECT_SECRET, OPENROUTER_API_KEY (gitignored)
├── .env.example              # committed template with empty values
├── .gitignore
└── docs/superpowers/specs/2026-04-24-shopping-agent-design.md
```

## Dependencies

- Runtime: **Bun** (unchanged).
- Production deps: `spectrum-ts` (existing), **`openai`** (new), **`zod`**
  (new — promoted to a direct dep even though it is already present
  transitively via `spectrum-ts`, so we own the version we use in
  `src/intent.ts`).
- Dev deps: `@types/bun`, `typescript` (unchanged).

## Config & running

1. `.env`:
   ```
   PROJECT_ID=...
   PROJECT_SECRET=...
   OPENROUTER_API_KEY=...
   ```
2. `bun install`
3. `bun run index.ts` — process stays running, logs
   `shopping agent listening…`.
4. Text the project's iMessage line from an iMessage-capable device.

## Success criteria

- `bun run index.ts` with all three env vars stays up without error.
- Texting `find me airpods pro under 200` returns a reply like
  `Got it — searching for AirPods Pro, under $200.` within a few seconds.
- Follow-up `actually make it 2` returns a reply mentioning `×2` with the
  same product, demonstrating history works.
- Texting `hi` returns the clarification prompt.
- Killing OpenRouter connectivity mid-session produces the friendly
  fallback reply, and the agent recovers once connectivity returns.
- No reply loop on the agent's own outbound messages (same invariant
  as v1).
