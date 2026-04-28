# Split frontend / backend implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pull the agent runtime out of the photon iMessage frontend and expose it as a self-contained HTTP backend that any frontend can call. Photon becomes a thin Spectrum/iMessage shim.

**Architecture:** Two processes on one machine. Backend lives in `src/` and exposes `POST /chat` + `GET /health` over `http://localhost:<port>` with per-frontend bearer tokens. Frontend lives in `frontends/photon/index.ts` as a Spectrum loop that POSTs each user message to the backend. Wire format defined in `shared/wire.ts` as type-only definitions.

**Tech Stack:** Bun, TypeScript, `Bun.serve()` for the HTTP layer (no framework), existing `pi-agent-core` / `pi-ai` / MCP SDK for the agent runtime, `spectrum-ts` for iMessage.

**Spec:** `docs/superpowers/specs/2026-04-29-split-frontend-backend-design.md`

---

## File structure (after this plan)

```
shared/
└── wire.ts                NEW. Type-only ChatRequest/ChatResponse contract.

src/
├── agent.ts               Existing. Unchanged.
├── mcp.ts                 Existing. Unchanged.
├── history.ts             Existing. Unchanged.
├── store.ts               NEW. HistoryStore interface + InMemoryHistoryStore.
├── auth.ts                NEW. parseApiKeys() + getAuthorizedFrontend().
└── server.ts              NEW. Bun.serve() entry point with /chat and /health.

frontends/
└── photon/
    └── index.ts           MOVED from repo root. Thin Spectrum + HTTP client.

tests/
├── history.test.ts        Existing. Unchanged.
├── reply.test.ts          Existing. Unchanged.
├── mcp-options.test.ts    Existing. Unchanged.
├── store.test.ts          NEW.
├── auth.test.ts           NEW.
└── smoke.ts               UPDATED. Hits backend over HTTP.

index.ts                   DELETED (moved into frontends/photon/).
package.json               UPDATED scripts.
```

---

## Task 1: Define the wire protocol

**Files:**
- Create: `shared/wire.ts`

- [ ] **Step 1: Create the directory and file**

```bash
mkdir -p shared
```

Then create `shared/wire.ts` with:

```ts
export type ChatRequest = {
  source: string;        // "imessage", "google", etc.
  senderId: string;      // namespace-local stable id
  text: string;          // the user's message
};

export type ChatResponse =
  | { ok: true; reply: string }
  | { ok: false; error: string };
```

- [ ] **Step 2: Verify typecheck still passes**

Run: `bun run typecheck`
Expected: clean output, no errors. The new file is type-only and isn't imported anywhere yet, so this is just confirming the file parses.

- [ ] **Step 3: Commit**

```bash
git add shared/wire.ts
git commit -m "$(cat <<'EOF'
feat(wire): define ChatRequest / ChatResponse types

Type-only contract between frontends and the backend. Imported by
both sides so the wire format stays consistent at compile time
without a runtime dependency between them.

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 2: HistoryStore (TDD)

**Files:**
- Create: `tests/store.test.ts`
- Create: `src/store.ts`

- [ ] **Step 1: Write the failing test**

Create `tests/store.test.ts`:

```ts
import { test, expect } from "bun:test";
import type { ChatTurn } from "../src/agent";
import { InMemoryHistoryStore } from "../src/store";

const userTurn = (text: string, t: number): ChatTurn => ({
  role: "user",
  content: text,
  timestamp: t,
});

test("get on a missing key returns an empty array", async () => {
  const store = new InMemoryHistoryStore();
  expect(await store.get("imessage:nobody")).toEqual([]);
});

test("set then get round-trips the same turns", async () => {
  const store = new InMemoryHistoryStore();
  const turns: ChatTurn[] = [userTurn("hi", 1), userTurn("again", 2)];
  await store.set("imessage:user1", turns);
  expect(await store.get("imessage:user1")).toEqual(turns);
});

test("two keys with the same senderId but different source do not collide", async () => {
  const store = new InMemoryHistoryStore();
  const imessageTurns: ChatTurn[] = [userTurn("from imessage", 1)];
  const googleTurns: ChatTurn[] = [userTurn("from google", 2)];
  await store.set("imessage:abc", imessageTurns);
  await store.set("google:abc", googleTurns);
  expect(await store.get("imessage:abc")).toEqual(imessageTurns);
  expect(await store.get("google:abc")).toEqual(googleTurns);
});

test("set overwrites previous turns at the same key", async () => {
  const store = new InMemoryHistoryStore();
  await store.set("imessage:user1", [userTurn("first", 1)]);
  await store.set("imessage:user1", [userTurn("second", 2)]);
  expect(await store.get("imessage:user1")).toEqual([userTurn("second", 2)]);
});
```

- [ ] **Step 2: Run the failing test**

Run: `bun test tests/store.test.ts`
Expected: FAIL — module `'../src/store'` not found.

- [ ] **Step 3: Implement `src/store.ts`**

Create `src/store.ts`:

```ts
import type { ChatTurn } from "./agent";

export interface HistoryStore {
  get(identityKey: string): Promise<ChatTurn[]>;
  set(identityKey: string, turns: ChatTurn[]): Promise<void>;
}

export class InMemoryHistoryStore implements HistoryStore {
  private readonly map = new Map<string, ChatTurn[]>();

  async get(identityKey: string): Promise<ChatTurn[]> {
    return this.map.get(identityKey) ?? [];
  }

  async set(identityKey: string, turns: ChatTurn[]): Promise<void> {
    this.map.set(identityKey, turns);
  }
}
```

- [ ] **Step 4: Run the test**

Run: `bun test tests/store.test.ts`
Expected: 4 pass, 0 fail.

- [ ] **Step 5: Run typecheck and full test suite**

Run: `bun run typecheck && bun test`
Expected: typecheck clean, 16 tests pass (12 existing + 4 new).

- [ ] **Step 6: Commit**

```bash
git add src/store.ts tests/store.test.ts
git commit -m "$(cat <<'EOF'
feat(store): HistoryStore interface + in-memory implementation

The explicit seam between the agent runtime and persistence. Async
signatures even for the in-memory case so future implementations
(SQLite, Redis, Postgres) can drop in without changing call sites.

Identity keys are namespaced "${source}:${senderId}" strings so two
frontends can route through the same backend without colliding on
identical-looking sender IDs.

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 3: Auth helpers (TDD)

**Files:**
- Create: `tests/auth.test.ts`
- Create: `src/auth.ts`

- [ ] **Step 1: Write the failing test**

Create `tests/auth.test.ts`:

```ts
import { test, expect } from "bun:test";
import { getAuthorizedFrontend, parseApiKeys } from "../src/auth";

// parseApiKeys

test("parseApiKeys: empty string yields an empty map", () => {
  expect(parseApiKeys("")).toEqual(new Map());
});

test("parseApiKeys: one name:token pair", () => {
  const result = parseApiKeys("photon:abc123");
  expect(result.get("abc123")).toBe("photon");
  expect(result.size).toBe(1);
});

test("parseApiKeys: multiple comma-separated pairs", () => {
  const result = parseApiKeys("photon:abc123,webchat:def456");
  expect(result.get("abc123")).toBe("photon");
  expect(result.get("def456")).toBe("webchat");
  expect(result.size).toBe(2);
});

test("parseApiKeys: skips entries without a colon", () => {
  const result = parseApiKeys("photon:abc,malformed,webchat:def");
  expect(result.get("abc")).toBe("photon");
  expect(result.get("def")).toBe("webchat");
  expect(result.size).toBe(2);
});

test("parseApiKeys: skips entries with empty name or empty token", () => {
  const result = parseApiKeys(":abc,photon:,webchat:def");
  expect(result.get("def")).toBe("webchat");
  expect(result.size).toBe(1);
});

// getAuthorizedFrontend

test("getAuthorizedFrontend: missing Authorization header → null", () => {
  const req = new Request("http://localhost/chat");
  const apiKeys = new Map([["abc", "photon"]]);
  expect(getAuthorizedFrontend(req, apiKeys)).toBeNull();
});

test("getAuthorizedFrontend: non-Bearer scheme → null", () => {
  const req = new Request("http://localhost/chat", {
    headers: { Authorization: "Basic abc" },
  });
  const apiKeys = new Map([["abc", "photon"]]);
  expect(getAuthorizedFrontend(req, apiKeys)).toBeNull();
});

test("getAuthorizedFrontend: unknown bearer token → null", () => {
  const req = new Request("http://localhost/chat", {
    headers: { Authorization: "Bearer unknown" },
  });
  const apiKeys = new Map([["abc", "photon"]]);
  expect(getAuthorizedFrontend(req, apiKeys)).toBeNull();
});

test("getAuthorizedFrontend: known bearer token returns frontend name", () => {
  const req = new Request("http://localhost/chat", {
    headers: { Authorization: "Bearer abc" },
  });
  const apiKeys = new Map([["abc", "photon"]]);
  expect(getAuthorizedFrontend(req, apiKeys)).toBe("photon");
});
```

- [ ] **Step 2: Run the failing test**

Run: `bun test tests/auth.test.ts`
Expected: FAIL — module `'../src/auth'` not found.

- [ ] **Step 3: Implement `src/auth.ts`**

Create `src/auth.ts`:

```ts
/**
 * Parse a BACKEND_API_KEYS env value of the form "name:token,name:token,..."
 * into a Map<token, frontendName>. Malformed pairs are silently skipped so
 * a typo in one entry doesn't take down all auth.
 *
 * Tokens must not contain ':' or ','. Names must not contain ':' or ','.
 */
export function parseApiKeys(envValue: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const pair of envValue.split(",")) {
    const colonIdx = pair.indexOf(":");
    if (colonIdx <= 0 || colonIdx === pair.length - 1) continue;
    const name = pair.slice(0, colonIdx);
    const token = pair.slice(colonIdx + 1);
    if (!name || !token) continue;
    map.set(token, name);
  }
  return map;
}

/**
 * Extract a Bearer token from the Authorization header and look it up in
 * the configured key map. Returns the resolved frontend name on success,
 * or null on missing/malformed/unknown.
 */
export function getAuthorizedFrontend(
  req: Request,
  apiKeys: Map<string, string>,
): string | null {
  const auth = req.headers.get("Authorization");
  if (!auth || !auth.startsWith("Bearer ")) return null;
  const token = auth.slice("Bearer ".length);
  return apiKeys.get(token) ?? null;
}
```

- [ ] **Step 4: Run the test**

Run: `bun test tests/auth.test.ts`
Expected: 9 pass, 0 fail.

- [ ] **Step 5: Run typecheck and full test suite**

Run: `bun run typecheck && bun test`
Expected: typecheck clean, 25 tests pass (16 from before + 9 new).

- [ ] **Step 6: Commit**

```bash
git add src/auth.ts tests/auth.test.ts
git commit -m "$(cat <<'EOF'
feat(auth): parseApiKeys + getAuthorizedFrontend helpers

Pure helpers for backend HTTP auth. parseApiKeys turns a
"name:token,name:token,..." env string into a Map<token, name> for
constant-time lookup; getAuthorizedFrontend extracts a Bearer token
from a Request and resolves it against that map.

Per-frontend tokens (rather than a single shared secret) so we can
rotate or revoke one frontend without coordinating across the rest,
and so logs can attribute each request to its source.

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 4: Backend HTTP server

**Files:**
- Create: `src/server.ts`
- Modify: `package.json` (add `start:backend` and `dev:backend` scripts)

This task is integration glue rather than TDD-able units — the testable parts (parseApiKeys, getAuthorizedFrontend, store) already have tests. Verification is by manual run + typecheck.

- [ ] **Step 1: Create `src/server.ts`**

```ts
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
```

- [ ] **Step 2: Add `start:backend` and `dev:backend` scripts to `package.json`**

In `package.json`, replace the existing `scripts` block:

```json
"scripts": {
  "start": "bun run index.ts",
  "dev": "bun run --watch index.ts",
  "typecheck": "bunx tsc --noEmit"
}
```

with (note: `start` and `dev` are kept temporarily so the existing photon frontend still runs until Task 6):

```json
"scripts": {
  "start": "bun run index.ts",
  "dev": "bun run --watch index.ts",
  "start:backend": "bun run src/server.ts",
  "dev:backend": "bun run --watch src/server.ts",
  "typecheck": "bunx tsc --noEmit"
}
```

- [ ] **Step 3: Run typecheck and full test suite**

Run: `bun run typecheck && bun test`
Expected: typecheck clean, 25 tests pass (no new tests in this task).

- [ ] **Step 4: Manual smoke — start the backend**

In a terminal, set env vars and start the backend:

```bash
BACKEND_API_KEYS="smoke:smoketoken" \
OPENROUTER_API_KEY="$OPENROUTER_API_KEY" \
bun run start:backend
```

Expected log output (in order):
- `connected to fast-mcp`
- `backend listening on http://localhost:3000`

Leave the backend running for the next steps.

- [ ] **Step 5: Manual smoke — health check**

In another terminal:

```bash
curl -s http://localhost:3000/health
```

Expected: `{"ok":true,"mcp":"connected"}`

- [ ] **Step 6: Manual smoke — unauthorized chat request**

```bash
curl -s -X POST http://localhost:3000/chat \
  -H "Content-Type: application/json" \
  -d '{"source":"smoke","senderId":"u1","text":"hi"}'
```

Expected: `{"ok":false,"error":"unauthorized"}` (no Authorization header).

- [ ] **Step 7: Manual smoke — authorized chat request**

```bash
curl -s -X POST http://localhost:3000/chat \
  -H "Authorization: Bearer smoketoken" \
  -H "Content-Type: application/json" \
  -d '{"source":"smoke","senderId":"u1","text":"Looking for wireless earbuds under $150"}'
```

Expected: `{"ok":true,"reply":"...some agent reply..."}` (the actual text varies; the shape is what matters).

If the chat request hangs longer than 30s, check the backend logs — the agent may be hitting the 120s timer or an MCP issue. If `(no reply)` comes back, check the backend logs for the agent's error trail.

- [ ] **Step 8: Stop the backend**

In the backend's terminal: `Ctrl-C`. Wait for clean shutdown.

- [ ] **Step 9: Commit**

```bash
git add src/server.ts package.json
git commit -m "$(cat <<'EOF'
feat(server): HTTP backend with /chat and /health

Bun.serve() entry point that wires together the existing agent runtime
behind a per-frontend bearer-token boundary. POST /chat takes a
ChatRequest, loads history via the InMemoryHistoryStore keyed by the
namespaced identity key, runs the agent, persists the turns, returns
ChatResponse. GET /health surfaces MCP connection state.

The agent is invoked with the identity key as its log prefix so log
lines surface the source ("[imessage:+12174170109] tool call: ...").

Existing index.ts photon entry point left in place so the system still
runs end-to-end during the cutover; replaced in a later task.

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 5: Update the smoke test to hit the backend

**Files:**
- Modify: `tests/smoke.ts`

Updating smoke before the photon cutover so we verify the backend in isolation. If the backend has a bug, we want to catch it here, not blame the frontend rewrite.

- [ ] **Step 1: Rewrite `tests/smoke.ts`**

Replace the entire contents of `tests/smoke.ts` with:

```ts
import type { ChatRequest, ChatResponse } from "../shared/wire";

const BACKEND_URL = process.env.BACKEND_URL ?? "http://localhost:3000";
const BACKEND_API_KEY = process.env.BACKEND_API_KEY ?? "";

if (!BACKEND_API_KEY) {
  console.error(
    "Missing BACKEND_API_KEY env var (must match a token in the backend's BACKEND_API_KEYS).",
  );
  process.exit(1);
}

const SOURCE = "smoke";
const SENDER_ID = `smoke-${Date.now()}`;

async function ask(text: string): Promise<string> {
  console.log(`\n>>> USER: ${text}`);
  const reqBody: ChatRequest = { source: SOURCE, senderId: SENDER_ID, text };
  const response = await fetch(`${BACKEND_URL}/chat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${BACKEND_API_KEY}`,
    },
    body: JSON.stringify(reqBody),
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`backend returned ${response.status}: ${text}`);
  }
  const json = (await response.json()) as ChatResponse;
  if (!json.ok) {
    throw new Error(`backend error: ${json.error}`);
  }
  console.log(`<<< AGENT: ${json.reply}`);
  return json.reply;
}

const r1 = await ask("Looking for wireless earbuds under $150");
const r2 = await ask("Place an order for the AirPods 4");
const r3 = await ask("yes confirm");

console.log("\n===== summary =====");
console.log(`turn 1 (search): ${r1.length} chars`);
console.log(`turn 2 (order without confirm): ${r2.length} chars`);
console.log(`turn 3 (confirm): ${r3.length} chars`);

process.exit(0);
```

Note: the in-memory check for `SPEND_GATE_ERROR_CODE` from the old smoke test is gone — history now lives behind the backend and isn't exposed. Visual inspection of `r2` (should ask for confirmation) is the substitute. We can add a debug endpoint later if a programmatic check becomes valuable.

- [ ] **Step 2: Run typecheck**

Run: `bun run typecheck`
Expected: clean output.

- [ ] **Step 3: Run the unit tests**

Run: `bun test`
Expected: 25 tests pass. (`smoke.ts` is a script, not a test file, so `bun test` doesn't pick it up.)

- [ ] **Step 4: Manual smoke — start the backend**

In one terminal:

```bash
BACKEND_API_KEYS="smoke:smoketoken" \
OPENROUTER_API_KEY="$OPENROUTER_API_KEY" \
bun run start:backend
```

Wait for `backend listening on http://localhost:3000`.

- [ ] **Step 5: Manual smoke — run the smoke script**

In another terminal:

```bash
BACKEND_API_KEY="smoketoken" bun run tests/smoke.ts
```

Expected output:
- `>>> USER: Looking for wireless earbuds under $150`
- `<<< AGENT: ...some search-result reply...`
- `>>> USER: Place an order for the AirPods 4`
- `<<< AGENT: ...something asking for confirmation...` (spend gate behavior)
- `>>> USER: yes confirm`
- `<<< AGENT: ...some order-status reply...`
- A summary block with three line-counts.

If turn 2's reply doesn't ask for confirmation, the spend gate didn't fire — investigate before continuing.

- [ ] **Step 6: Stop the backend**

`Ctrl-C` in the backend terminal.

- [ ] **Step 7: Commit**

```bash
git add tests/smoke.ts
git commit -m "$(cat <<'EOF'
test(smoke): hit backend over HTTP instead of importing runAgent

Smoke is now a true end-to-end check against the running backend.
Drops the in-memory spend_gate inspection that was reading the
in-process history map — that history now lives behind the backend
and the substitute is visual inspection of turn 2's reply (should
ask for confirmation). A debug endpoint is a future option if
programmatic checking becomes useful.

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 6: Cut the photon frontend over to HTTP

**Files:**
- Create: `frontends/photon/index.ts`
- Delete: `index.ts`
- Modify: `package.json` (replace `start` / `dev` with `start:photon` / `dev:photon`)

This is the cutover. After this task, the only path from iMessage to the agent runs through the backend.

- [ ] **Step 1: Create the photon frontend directory and file**

```bash
mkdir -p frontends/photon
```

Create `frontends/photon/index.ts`:

```ts
import { Spectrum } from "spectrum-ts";
import { imessage } from "spectrum-ts/providers/imessage";
import type { ChatRequest, ChatResponse } from "../../shared/wire";

const projectId = process.env.PROJECT_ID;
const projectSecret = process.env.PROJECT_SECRET;
const backendUrl = process.env.BACKEND_URL;
const backendApiKey = process.env.BACKEND_API_KEY;

if (!projectId || !projectSecret || !backendUrl || !backendApiKey) {
  console.error(
    "Missing PROJECT_ID, PROJECT_SECRET, BACKEND_URL, or BACKEND_API_KEY in environment",
  );
  process.exit(1);
}

const FALLBACK_REPLY = "Sorry, my brain glitched — try again in a sec.";

const app = await Spectrum({
  projectId,
  projectSecret,
  providers: [imessage.config()],
});

console.log(`photon frontend listening; backend at ${backendUrl}`);

for await (const [space, message] of app.messages) {
  await space.responding(async () => {
    if (message.content.type !== "text") return;

    const senderId = message.sender.id;
    const text = message.content.text;
    console.log(`[${senderId}] user: ${text}`);

    const reqBody: ChatRequest = { source: "imessage", senderId, text };

    let replyText: string;
    try {
      const response = await fetch(`${backendUrl}/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${backendApiKey}`,
        },
        body: JSON.stringify(reqBody),
      });

      if (!response.ok) {
        console.error(`[${senderId}] backend status ${response.status}`);
        replyText = FALLBACK_REPLY;
      } else {
        const json = (await response.json()) as ChatResponse;
        if (json.ok) {
          replyText = json.reply;
        } else {
          console.error(`[${senderId}] backend error: ${json.error}`);
          replyText = FALLBACK_REPLY;
        }
      }
    } catch (err) {
      console.error(`[${senderId}] fetch failed:`, err);
      replyText = FALLBACK_REPLY;
    }

    try {
      await message.reply(replyText);
    } catch (err) {
      console.error("message.reply failed:", err);
    }
  });
}
```

- [ ] **Step 2: Delete the root `index.ts`**

Use `git rm` so the deletion is staged for the commit in step 8:

```bash
git rm index.ts
```

- [ ] **Step 3: Update `package.json` scripts**

Replace the existing `scripts` block with:

```json
"scripts": {
  "start:backend": "bun run src/server.ts",
  "dev:backend": "bun run --watch src/server.ts",
  "start:photon": "bun run frontends/photon/index.ts",
  "dev:photon": "bun run --watch frontends/photon/index.ts",
  "typecheck": "bunx tsc --noEmit"
}
```

The original `start` and `dev` (which pointed at the now-deleted root `index.ts`) are removed.

- [ ] **Step 4: Run typecheck and full test suite**

Run: `bun run typecheck && bun test`
Expected: typecheck clean, 25 tests pass.

- [ ] **Step 5: Manual smoke — start backend and photon frontend together**

In terminal 1:

```bash
BACKEND_API_KEYS="photon:photontoken" \
OPENROUTER_API_KEY="$OPENROUTER_API_KEY" \
bun run start:backend
```

Wait for `backend listening on http://localhost:3000`.

In terminal 2:

```bash
PROJECT_ID="$PROJECT_ID" \
PROJECT_SECRET="$PROJECT_SECRET" \
BACKEND_URL="http://localhost:3000" \
BACKEND_API_KEY="photontoken" \
bun run start:photon
```

Expected: `photon frontend listening; backend at http://localhost:3000`.

- [ ] **Step 6: Manual smoke — text the iMessage line**

From an iMessage-capable device, text the configured Spectrum line a single message: `Looking for wireless earbuds under $150`.

Expected:
- Photon terminal shows `[<senderId>] user: Looking for wireless earbuds under $150`.
- Backend terminal shows `[imessage:<senderId>] (via photon) user: Looking for wireless earbuds under $150`.
- Backend terminal shows tool calls and a final reply being assembled.
- Photon terminal shows the reply text being sent back.
- The iMessage device receives the agent's reply.

If anything fails, check both terminals' logs. If photon shows `backend status 500`, the agent threw — check backend logs. If photon shows `backend status 401`, the API key isn't matching — re-check `BACKEND_API_KEYS` (server side) vs `BACKEND_API_KEY` (frontend side).

- [ ] **Step 7: Stop both processes**

`Ctrl-C` in each terminal.

- [ ] **Step 8: Commit**

The deletion of `index.ts` was already staged in step 2 via `git rm`, so we just need to stage the new files and the `package.json` change:

```bash
git add frontends/photon/index.ts package.json
git commit -m "$(cat <<'EOF'
feat(frontend): cut photon over to HTTP backend

The photon entry point is now a thin Spectrum/iMessage shim that
POSTs each user message to the backend and replies with whatever
text comes back. No more local agent / MCP / history imports —
the wire protocol is the entire boundary.

package.json scripts split into start:backend / dev:backend (the
HTTP service) and start:photon / dev:photon (the iMessage shim).
Local dev now uses two terminals; the backend can be reused by
future frontends without touching this file.

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 7: Final verification

- [ ] **Step 1: Confirm the working tree is clean and all checks pass**

```bash
git status
bun run typecheck
bun test
```

Expected: working tree clean, typecheck clean, 25 tests pass.

- [ ] **Step 2: Confirm the file layout matches the plan**

```bash
ls shared/ src/ frontends/photon/ tests/
```

Expected: `shared/wire.ts`, `src/{agent,mcp,history,store,auth,server}.ts`, `frontends/photon/index.ts`, `tests/{history,reply,mcp-options,store,auth}.test.ts` plus `tests/smoke.ts`. No root `index.ts`.

- [ ] **Step 3: Review the commit log**

```bash
git log --oneline cc9bb3e..HEAD
```

Expected: 6 commits in order — wire, store, auth, server, smoke, photon-cutover.

- [ ] **Step 4: End-to-end run-through (optional, but recommended)**

Repeat Task 6 Step 5 + Step 6 to text the iMessage line one more time and confirm the full pipeline works after a fresh restart.

---

## Notes for the implementer

- **Bun version:** Tested with `bun 1.3.13` (per `bun test` output in this repo). The `Bun.serve()` API used here is stable from 1.0+.
- **`.env` file:** Update yours to add `BACKEND_PORT` (optional), `BACKEND_API_KEYS`, `BACKEND_URL`, `BACKEND_API_KEY`. Bun loads `.env` automatically for both processes.
- **Port choice:** Default is 3000. Override with `BACKEND_PORT` if 3000 is taken.
- **No worktree:** Working directly on branch `feat/split-backend`.
- **`smoke.ts` requires the backend running.** This is a behavioral change from the previous smoke (which booted MCP and ran the agent in-process). Document this fact in any README updates.
- **Unused frontend dependencies after Task 6:** `@modelcontextprotocol/sdk`, `@mariozechner/pi-ai`, `@mariozechner/pi-agent-core`, `zod`. They stay listed in `package.json` since the backend still needs them. When the photon frontend is later extracted to its own repo, those drop from its dependency list.
