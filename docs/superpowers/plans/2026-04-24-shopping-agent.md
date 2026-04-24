# Shopping Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Evolve the `fast!` echo agent into a shopping agent: parse each inbound iMessage into a structured shopping intent via OpenRouter (Claude Haiku 4.5), remember per-sender history, and reply with a natural-language confirmation of what was understood.

**Architecture:** Single long-running Bun process. `index.ts` wires the Spectrum loop and owns a per-sender history `Map`. Two small modules split responsibilities: `src/intent.ts` parses free-form text into a Zod-validated `Intent` via OpenRouter (with one retry); `src/reply.ts` is a pure function that turns an `Intent` into a friendly reply string. No real search or order API is called — the agent only states the parsed intent.

**Tech Stack:** Bun, TypeScript, `spectrum-ts` (existing), `openai` SDK (new — points at OpenRouter), `zod` (new — direct dep for the intent schema).

**Spec:** `docs/superpowers/specs/2026-04-24-shopping-agent-design.md`

---

## File Structure

| File | Status | Responsibility |
|---|---|---|
| `index.ts` | Rewrite | Spectrum loop, env validation, per-sender history `Map`, inbound-message handler that glues `parseIntent` → `formatReply` → `message.reply` |
| `src/intent.ts` | New | Zod `Intent` schema + type, `ChatMessage` type, `SYSTEM_PROMPT`, OpenRouter client, `parseIntent(history)` with one retry |
| `src/reply.ts` | New | Pure `formatReply(intent) → string`, including the `unclear` clarification prompt |
| `package.json` | Modify | Add `openai` and `zod` deps |
| `.env.example` | Modify | Add `OPENROUTER_API_KEY=` |

No tests (spec explicitly puts tests out of scope for v2, matching v1). Each task ends with a typecheck + commit, and Task 7 runs a manual smoke test against a live iMessage line.

---

## Task 1: Install new dependencies

**Files:**
- Modify: `package.json`
- Modify: `bun.lock` (auto-updated by `bun install`)

- [ ] **Step 1: Add `openai` and `zod` to dependencies**

Edit `package.json` so the `dependencies` block becomes:

```json
  "dependencies": {
    "openai": "^4.77.0",
    "spectrum-ts": "^0.8.0",
    "zod": "^3.23.8"
  }
```

Leave everything else in `package.json` unchanged.

- [ ] **Step 2: Install**

Run:

```bash
bun install
```

Expected: bun reports installing `openai`, `zod`, and their transitive deps; `bun.lock` is updated.

- [ ] **Step 3: Sanity-check the install**

Run:

```bash
bun pm ls | grep -E "openai|zod"
```

Expected: both packages show up at the top-level of the tree with the installed versions.

- [ ] **Step 4: Commit**

```bash
git add package.json bun.lock
git commit -m "chore: add openai and zod deps for shopping agent"
```

---

## Task 2: Add `OPENROUTER_API_KEY` to `.env.example`

**Files:**
- Modify: `.env.example`

- [ ] **Step 1: Add the new env var**

Edit `.env.example` so it reads:

```
PROJECT_ID=
PROJECT_SECRET=
OPENROUTER_API_KEY=
```

- [ ] **Step 2: Remind the operator (manual, outside git)**

The operator must also add a real value for `OPENROUTER_API_KEY` to their local `.env` (gitignored) before `bun run index.ts` will start. No code step here — just a reminder.

- [ ] **Step 3: Commit**

```bash
git add .env.example
git commit -m "chore: add OPENROUTER_API_KEY to env template"
```

---

## Task 3: Define `Intent` schema and `ChatMessage` type in `src/intent.ts`

**Files:**
- Create: `src/intent.ts`

- [ ] **Step 1: Create the file with schema and types only**

Create `src/intent.ts` with exactly this content:

```ts
import { z } from "zod";

export const Intent = z
  .object({
    action: z.enum(["search", "order", "unclear"]),
    product: z.string().nullable(),
    quantity: z.number().int().positive().default(1),
    constraints: z.string().default(""),
  })
  .refine(
    (i) => i.action === "unclear" || (i.product !== null && i.product.length > 0),
    { message: "product must be a non-empty string when action is search or order" },
  );

export type Intent = z.infer<typeof Intent>;

export type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};
```

Why `.refine`: this folds the post-parse "product required for search/order" check into validation itself, so a single `Intent.parse(...)` call enforces the full contract and a violation triggers the retry path via a thrown `ZodError`.

- [ ] **Step 2: Typecheck**

Run:

```bash
bun run typecheck
```

Expected: exits 0, no errors.

- [ ] **Step 3: Commit**

```bash
git add src/intent.ts
git commit -m "feat(intent): add Intent zod schema and ChatMessage type"
```

---

## Task 4: Implement `parseIntent` in `src/intent.ts`

**Files:**
- Modify: `src/intent.ts`

- [ ] **Step 1: Append the OpenRouter client, prompt, and `parseIntent` function**

Open `src/intent.ts` and add these imports and exports below the existing schema/types (do not remove anything already in the file). Final file should look like this in full:

```ts
import { z } from "zod";
import OpenAI from "openai";

export const Intent = z
  .object({
    action: z.enum(["search", "order", "unclear"]),
    product: z.string().nullable(),
    quantity: z.number().int().positive().default(1),
    constraints: z.string().default(""),
  })
  .refine(
    (i) => i.action === "unclear" || (i.product !== null && i.product.length > 0),
    { message: "product must be a non-empty string when action is search or order" },
  );

export type Intent = z.infer<typeof Intent>;

export type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

const SYSTEM_PROMPT = `You are a shopping intent parser. Given the user's latest message (with prior turns for context), output ONLY a JSON object with this shape:

  { "action": "search" | "order" | "unclear",
    "product": string | null,
    "quantity": integer >= 1,
    "constraints": string }

Rules:
- "order" = the user clearly wants to buy / place an order now ("order X", "buy me X", "get me X", "place the order").
- "search" = anything browsing-ish: "find", "look for", "what's the price of", "show me", "any X under $50?".
- "unclear" = message is not a shopping request (greetings, chit-chat, ambiguous follow-ups with no prior context).
- Use prior turns to resolve references like "that one", "same as last time", "make it 2 instead".
- Default quantity to 1 when unspecified.
- Put everything else (price caps, colors, brands, notes) in "constraints" as a short phrase. Empty string if none.
- product is null ONLY when action is "unclear".`;

const client = new OpenAI({
  baseURL: "https://openrouter.ai/api/v1",
  apiKey: process.env.OPENROUTER_API_KEY,
});

async function callOnce(history: ChatMessage[]): Promise<Intent> {
  const response = await client.chat.completions.create({
    model: "anthropic/claude-haiku-4.5",
    response_format: { type: "json_object" },
    messages: [{ role: "system", content: SYSTEM_PROMPT }, ...history],
  });

  const content = response.choices[0]?.message?.content;
  if (!content) throw new Error("OpenRouter returned empty content");

  return Intent.parse(JSON.parse(content));
}

export async function parseIntent(history: ChatMessage[]): Promise<Intent> {
  try {
    return await callOnce(history);
  } catch (err) {
    console.error("parseIntent: first attempt failed, retrying once:", err);
    return await callOnce(history);
  }
}
```

Notes on why this shape:
- `parseIntent` throws after the second failure; the handler in `index.ts` catches and issues the friendly fallback reply.
- Network errors from the SDK, `JSON.parse` errors, and Zod errors (including the `.refine` check) all funnel through the same `try/catch`, so one retry covers all failure modes from the spec.
- The OpenAI SDK's `ChatCompletionMessageParam` accepts our `{role: "user" | "assistant", content: string}` shape directly, so no assertion needed.

- [ ] **Step 2: Typecheck**

Run:

```bash
bun run typecheck
```

Expected: exits 0, no errors. If an error appears about `process.env.OPENROUTER_API_KEY` being possibly undefined, note that the `OpenAI` client's `apiKey` accepts `string | undefined`; no change needed. If the error is about something else, fix it before committing.

- [ ] **Step 3: Commit**

```bash
git add src/intent.ts
git commit -m "feat(intent): parse shopping intent via OpenRouter with one retry"
```

---

## Task 5: Create `src/reply.ts` with `formatReply`

**Files:**
- Create: `src/reply.ts`

- [ ] **Step 1: Create the file**

Create `src/reply.ts` with exactly this content:

```ts
import type { Intent } from "./intent";

export function formatReply(intent: Intent): string {
  switch (intent.action) {
    case "search": {
      const qty = intent.quantity > 1 ? ` (×${intent.quantity})` : "";
      const extra = intent.constraints ? `, ${intent.constraints}` : "";
      return `Got it — searching for ${intent.product}${qty}${extra}.`;
    }
    case "order": {
      const qty = intent.quantity > 1 ? `${intent.quantity}× ` : "";
      const extra = intent.constraints ? ` (${intent.constraints})` : "";
      return `On it — placing an order for ${qty}${intent.product}${extra}.`;
    }
    case "unclear":
      return `I'm your shopping assistant — what are you looking to buy? (e.g. "find AirPods under $200" or "order a new toothbrush")`;
  }
}
```

`product` is typed as `string | null` on `Intent`, but the schema's `.refine` guarantees it is a non-empty string whenever `action` is `"search"` or `"order"`. Template-string interpolation of a guaranteed-non-null value is fine here; we deliberately avoid a runtime re-check in this pure formatter.

- [ ] **Step 2: Typecheck**

Run:

```bash
bun run typecheck
```

Expected: exits 0, no errors.

- [ ] **Step 3: Commit**

```bash
git add src/reply.ts
git commit -m "feat(reply): format shopping intent into natural-language reply"
```

---

## Task 6: Rewrite `index.ts` to wire the shopping handler

**Files:**
- Modify: `index.ts` (full rewrite)

- [ ] **Step 1: Replace the file contents**

Replace the entire contents of `index.ts` with:

```ts
import { Spectrum } from "spectrum-ts";
import { imessage } from "spectrum-ts/providers/imessage";
import { parseIntent, type ChatMessage } from "./src/intent";
import { formatReply } from "./src/reply";

const projectId = process.env.PROJECT_ID;
const projectSecret = process.env.PROJECT_SECRET;
const openrouterApiKey = process.env.OPENROUTER_API_KEY;

if (!projectId || !projectSecret || !openrouterApiKey) {
  console.error(
    "Missing PROJECT_ID, PROJECT_SECRET, or OPENROUTER_API_KEY in environment",
  );
  process.exit(1);
}

const MAX_TURNS = 10;
const history = new Map<string, ChatMessage[]>();

const app = await Spectrum({
  projectId,
  projectSecret,
  providers: [imessage.config()],
});

console.log("shopping agent listening for iMessages…");

for await (const [space, message] of app.messages) {
  await space.responding(async () => {
    if (message.content.type !== "text") return;

    const senderId = message.sender.id;
    if (!history.has(senderId)) history.set(senderId, []);
    const turns = history.get(senderId)!;

    turns.push({ role: "user", content: message.content.text });
    if (turns.length > MAX_TURNS) turns.splice(0, turns.length - MAX_TURNS);

    let replyText: string;
    try {
      const intent = await parseIntent(turns);
      replyText = formatReply(intent);
      turns.push({ role: "assistant", content: replyText });
      if (turns.length > MAX_TURNS) turns.splice(0, turns.length - MAX_TURNS);
    } catch (err) {
      console.error("failed to parse intent after retry:", err);
      replyText = "Sorry, my brain glitched — try again in a sec.";
      // Deliberately do NOT push an assistant turn for the fallback,
      // so future parses aren't contaminated by the error message.
    }

    try {
      await message.reply(replyText);
    } catch (err) {
      console.error("message.reply failed:", err);
    }
  });
}
```

Key invariants (all lifted straight from the spec):
- History keyed by `sender.id`, not `space.id`.
- User turn is persisted even on fallback; assistant turn is only persisted on success.
- Trim happens after every `push` that could exceed `MAX_TURNS`.
- `turns` is the map's own array reference — mutating it is enough; no need to call `history.set` again after the initial insertion.
- Non-text messages are skipped silently (same as v1).
- A failed `message.reply` is logged but not retried (avoid reply loops).

- [ ] **Step 2: Typecheck**

Run:

```bash
bun run typecheck
```

Expected: exits 0, no errors.

- [ ] **Step 3: Commit**

```bash
git add index.ts
git commit -m "feat: wire shopping intent parser into Spectrum handler"
```

---

## Task 7: Smoke test against a live iMessage line

**Files:** none (manual verification).

This task proves the success criteria from the spec. Requires a real `.env` with all three keys set and an iMessage-capable device that can text the project's Spectrum line.

- [ ] **Step 1: Start the agent**

Run:

```bash
bun run index.ts
```

Expected: log line `shopping agent listening for iMessages…`. Leave the process running in this terminal.

- [ ] **Step 2: Search request**

From an iMessage device, text the project's line:

```
find me airpods pro under 200
```

Expected reply (within a few seconds): something close to

```
Got it — searching for AirPods Pro, under $200.
```

Exact wording may vary slightly since the LLM drives extraction of `product` and `constraints`, but the shape should match the `search` template and include a reasonable product name and price constraint.

- [ ] **Step 3: Follow-up that exercises history**

From the same iMessage device, next text:

```
actually make it 2
```

Expected reply: a message that mentions `×2` and the same product from the prior turn (e.g. `Got it — searching for AirPods Pro (×2), under $200.`). If the product is absent or the quantity isn't 2, history isn't flowing — stop and debug before moving on.

- [ ] **Step 4: Order request**

Text:

```
order a new toothbrush
```

Expected reply: something matching the `order` template, e.g.

```
On it — placing an order for toothbrush.
```

- [ ] **Step 5: Unclear request**

From a *different* iMessage device (so this sender has no prior history), text:

```
hi
```

Expected reply: the clarification prompt:

```
I'm your shopping assistant — what are you looking to buy? (e.g. "find AirPods under $200" or "order a new toothbrush")
```

- [ ] **Step 6: Fallback path**

Simulate OpenRouter being unreachable: stop the agent, set `OPENROUTER_API_KEY=bogus` in `.env`, restart, and text anything.

Expected reply:

```
Sorry, my brain glitched — try again in a sec.
```

The process should stay running (no crash) and log two stack traces (initial attempt + retry). Restore the real key afterwards and verify a subsequent text succeeds.

- [ ] **Step 7: No self-loop**

Observe the terminal during the above tests. Expected: the agent does **not** log inbound messages for its own outbound replies. (If it does, add a `message.direction === "outbound"` guard early in the handler — but v1 did not need one, so this should still hold.)

- [ ] **Step 8: Final commit (if any tweaks)**

If Steps 2–7 revealed any behavior that needed a small fix, commit the fix with a descriptive message. If no fixes were needed, skip this step — Task 7 does not require its own commit.

---

## Self-Review

Spec coverage check, run against `docs/superpowers/specs/2026-04-24-shopping-agent-design.md`:

- Scope — in-scope items are covered by Tasks 1–6; out-of-scope items (real search/order, persistence, auth, tests) are untouched. ✓
- Architecture — `index.ts` / `src/intent.ts` / `src/reply.ts` split matches the spec's unit table (Task 3–6). ✓
- `sender.id` keying — Task 6 Step 1. ✓
- Intent schema + `.refine` enforcing non-empty product on search/order — Task 3 Step 1. ✓
- System prompt with exact rules — Task 4 Step 1. ✓
- OpenRouter call (base URL, model, JSON mode, messages) — Task 4 Step 1. ✓
- One retry covering network, JSON-parse, and Zod failures — Task 4 Step 1. ✓
- Reply templates for `search`, `order`, `unclear` — Task 5 Step 1. ✓
- History map, per-sender, capped at 10, user turn persisted on fallback, assistant turn only on success — Task 6 Step 1. ✓
- Env validation at startup (`PROJECT_ID`, `PROJECT_SECRET`, `OPENROUTER_API_KEY`) — Task 6 Step 1. ✓
- Non-text messages skipped silently — Task 6 Step 1. ✓
- `message.reply` failure logged, not retried — Task 6 Step 1. ✓
- Success criteria (search, follow-up, unclear, fallback, no self-loop) — Task 7. ✓

Placeholder scan: no TBDs, no "similar to", no hand-wavy error-handling instructions. All code is shown in full. ✓

Type consistency: `Intent` exported from `src/intent.ts` is imported by `src/reply.ts` (type-only) and used by `index.ts` via `parseIntent`. `ChatMessage` exported from `src/intent.ts` is imported by `index.ts`. `parseIntent(history: ChatMessage[])` signature matches the call site in `index.ts`. `formatReply(intent: Intent)` signature matches the call site. `MAX_TURNS = 10` is defined once and used for all trim operations. ✓
