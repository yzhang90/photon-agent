# Split frontend / backend — design

## Purpose

Pull the agent runtime out of the photon iMessage frontend and expose it as
a self-contained backend service that any future frontend (web chat with
Google auth, Slack, Discord, etc.) can call. The photon frontend becomes a
thin Spectrum/iMessage adapter that hands user text to the backend and
relays whatever reply comes back. The backend owns the agent, the MCP
client, conversation history, and the spend gate.

## Goals

- One backend, many frontends. Adding a new frontend should be "implement
  the wire protocol against your platform" — no agent or MCP knowledge
  required.
- Identity isolation across frontends. An iMessage user and a future
  Google-authenticated web user with the same handle are distinct users
  with distinct histories.
- Per-frontend authentication so we can rotate or revoke a single
  frontend's access without coordinating across the others.
- Local-first deployment that doesn't paint us into a corner if we later
  move the backend onto a separate host.

## Non-goals (v1)

- Streaming or partial responses. Single request → single reply.
- Cross-frontend account linking (one human bridging iMessage and web).
  Possible later as a separate feature on top of this design.
- Backend-side verification of frontend-attested identities (e.g., the
  backend re-validating a Google ID token). Frontends are trusted because
  they hold a bearer token.
- Persistent storage. History lives behind an interface, but the only
  implementation is in-memory.
- Public deployment, HTTPS, or multi-host orchestration.

## Architecture

Two processes on one machine. The frontend talks to the backend over
`http://localhost:<port>` with a per-frontend bearer token in the
`Authorization` header. The wire format is defined in `shared/wire.ts`
(type-only) so both sides stay in sync at compile time without sharing any
runtime code.

```
                                            ┌────────────────────────────────┐
                                            │  src/  (backend process)       │
  iMessage user                              │                                │
        │                                    │  ┌──────────────────────────┐  │
        ▼                                    │  │ src/server.ts            │  │
  ┌────────────────────────┐                 │  │   POST /chat             │  │
  │ frontends/photon/      │                 │  │   GET  /health           │  │
  │   index.ts             │  HTTP/JSON      │  │   bearer auth middleware │  │
  │                        │  Bearer auth    │  │     ↓                    │  │
  │   for await iMessage:  │  ────────────►  │  │   runAgent(req → reply)  │  │
  │     POST /chat         │                 │  │                          │  │
  │     await reply text   │  ◄────────────  │  └──────────────┬───────────┘  │
  │     reply via Spectrum │                 │                  │              │
  └────────────────────────┘                 │                  ▼              │
                                            │     ┌──────────────────────┐   │
                                            │     │ HistoryStore         │   │
                                            │     │ (in-memory v1)       │   │
                                            │     └──────────────────────┘   │
                                            │                  │              │
                                            │                  ▼              │
                                            │     ┌──────────────────────┐   │
                                            │     │ Agent (pi-agent-core)│   │
                                            │     │   + MCP client       │   │
                                            │     │   + spend gate       │   │
                                            │     └──────────────────────┘   │
                                            └────────────────────────────────┘
```

## Identity model

Every user is identified by a namespaced **identity key** of the form
`${source}:${senderId}`, where:

- `source` is the frontend's name (e.g., `imessage`, `google`, `slack`).
- `senderId` is the per-source stable identifier the frontend hands us
  (the iMessage handle, the Google `sub` claim, the Slack user ID).

Examples: `imessage:+12174170109`, `google:1234567890`.

The identity key is the primary key for everything user-scoped on the
backend: history lookups, log line prefixes, future per-user state. It is
constructed at the request boundary in `src/server.ts` and threaded
through the rest of the backend unchanged.

The backend never re-validates the `senderId` — it trusts that the
authenticated frontend has done its own identity work (Google OIDC for
web, iMessage's verified handle for photon, etc.). If we later need
defense-in-depth verification, that's an additive change (the frontend
forwards a verifiable token; the backend validates it against the
provider's JWKS) and out of scope here.

## Authentication

Each frontend has its own bearer token. The backend's environment carries
a `BACKEND_API_KEYS` map of `name:token` pairs:

```
BACKEND_API_KEYS=photon:abc123,webchat:def456
```

At startup, the server parses this into a `Map<string, string>` (token →
frontend name). On every authenticated request, the
`Authorization: Bearer <token>` header is looked up; recognized tokens
pass through and the resolved frontend name is logged with the request
for traceability. Unknown or missing tokens get `401`.

If `BACKEND_API_KEYS` is missing or empty, the server logs a warning at
startup and rejects all requests with `401` — safer default than "no auth
required".

The bearer token is a server-to-server secret. For the photon frontend
it lives in the photon process's environment and never reaches the user.
A future web-chat frontend must keep its token server-side as well (Next.js
server route, etc.); browser-only architectures would leak it via DevTools.
That constraint is a property of the web frontend's design, not this one.

## Wire protocol

Defined as TypeScript type definitions in `shared/wire.ts`. No runtime
code or third-party dependencies:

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

### Endpoints

**`POST /chat`**

- Headers: `Authorization: Bearer <token>`, `Content-Type: application/json`.
- Body: a `ChatRequest`.
- Success: `200 OK`, `{ ok: true, reply: string }`. The `reply` field is
  always a non-empty string — the backend substitutes `"(no reply)"` when
  the agent produces no text, so frontends never have to handle the
  empty-reply case.
- Errors: see table below.

**`GET /health`**

- No auth required.
- Always returns `200 OK` with `{ ok: true, mcp: "connected" | "disconnected" }`.
  The `mcp` field surfaces whether the backend's MCP client is alive,
  letting ops distinguish "server is up but can't reach fast-mcp" from
  "server is down".

### Error response semantics

| Status | When                                                                  | Body                                       |
| ------ | --------------------------------------------------------------------- | ------------------------------------------ |
| 200    | Agent ran, reply produced (including the substituted `(no reply)`)    | `{ ok: true, reply: "..." }`               |
| 400    | Body missing/malformed: not valid JSON, or any required field absent  | `{ ok: false, error: "invalid_request" }`  |
| 401    | Missing `Authorization` header, or token not in the configured map    | `{ ok: false, error: "unauthorized" }`     |
| 500    | Agent threw, MCP not connected, or any unhandled error                | `{ ok: false, error: "internal_error" }`   |

Error bodies are intentionally low-detail. The backend logs the full
underlying reason; the frontend doesn't need it and shouldn't depend on
its shape.

### Timeouts

The backend's existing `RUN_TIMEOUT_MS = 120_000` still bounds the agent
run. The frontend uses `fetch` with no explicit client-side timeout, so
the backend's timer is the binding deadline. If the frontend ever wants
its own guardrail, it should set the value above 120s (e.g., 150s) so the
backend's timer always fires first and produces a real reply (including
the spend-aware fallback when applicable).

## Module breakdown

```
shared/
└── wire.ts                Type-only ChatRequest/ChatResponse definitions.
                           Imported by both sides; no runtime code.

src/                       (backend, unchanged location)
├── agent.ts               Existing. runAgent() signature unchanged.
├── mcp.ts                 Existing.
├── history.ts             Existing. truncateHistory().
├── store.ts               NEW. HistoryStore interface + InMemoryHistoryStore.
└── server.ts              NEW. Bun.serve() with auth middleware and route handlers.

frontends/
└── photon/
    └── index.ts           MOVED + reduced. Spectrum loop + HTTP client.

tests/
├── history.test.ts        Existing. Unchanged.
├── reply.test.ts          Existing. Unchanged.
├── mcp-options.test.ts    Existing. Unchanged.
├── store.test.ts          NEW. Unit tests for InMemoryHistoryStore.
├── auth.test.ts           NEW. Unit tests for parseApiKeys().
└── smoke.ts               UPDATED. Hits the backend over HTTP.
```

### `shared/wire.ts`

Single source of truth for the request/response contract. Pure type
exports, no runtime imports. Anyone implementing a new frontend imports
from here.

### `src/store.ts`

The explicit seam between the agent runtime and persistence. The
interface is the contract; the in-memory implementation is what we ship:

```ts
export interface HistoryStore {
  get(identityKey: string): Promise<ChatTurn[]>;
  set(identityKey: string, turns: ChatTurn[]): Promise<void>;
}

export class InMemoryHistoryStore implements HistoryStore {
  private readonly map = new Map<string, ChatTurn[]>();
  async get(key: string) { return this.map.get(key) ?? []; }
  async set(key: string, turns: ChatTurn[]) { this.map.set(key, turns); }
}
```

Async signatures even for the in-memory case so future implementations
(SQLite, Redis, Postgres) can drop in without changing call sites.

### `src/server.ts`

The new entry point for the backend process. Responsibilities:

1. Read `BACKEND_API_KEYS` from env, parse into a `Map<token, frontendName>`
   via a small pure helper `parseApiKeys(envValue: string)` (testable in
   isolation).
2. Connect to fast-mcp once at startup (existing `connectFastMcp()`).
3. Instantiate `InMemoryHistoryStore`.
4. `Bun.serve({ port, fetch })` with handlers for `POST /chat` and
   `GET /health`.
5. Auth middleware: extract bearer token, look up frontend name, log it
   on every request. Unknown token → `401`.
6. `/chat` handler: parse and validate body, build identity key, load
   history via `store.get`, call `runAgent(turns, mcp, identityKey, text)`,
   apply truncation via `truncateHistory`, persist via `store.set`,
   substitute `(no reply)` if needed, return `200`.

`runAgent`'s `senderId` parameter (semantically a log prefix) is passed
the namespaced identity key rather than the raw `senderId` from the
request. Log lines therefore surface the source:
`[imessage:+12174170109] tool call: ...`. The agent's TypeScript
signature is unchanged (still `senderId: string`); only the value passed
in changes.

### `frontends/photon/index.ts`

Reduced to a thin Spectrum/iMessage shim. Responsibilities:

1. Read `PROJECT_ID`, `PROJECT_SECRET`, `BACKEND_URL`, `BACKEND_API_KEY`
   from env.
2. Connect to Spectrum with the iMessage provider (existing).
3. For each inbound text message: call `space.responding(...)` to keep
   the typing indicator alive; build a `ChatRequest`; POST to
   `${BACKEND_URL}/chat` with the bearer token; reply with the returned
   text via `message.reply()`.
4. On any non-200 response or transport error: reply with the existing
   "Sorry, my brain glitched — try again in a sec." fallback. Log the
   underlying error.

After the cutover the file is around 40 lines and imports nothing from
`src/`.

## Data flow

One inbound iMessage, end to end:

1. **iMessage user** texts: `"place order for the AirPods"`.
2. **`frontends/photon/index.ts`**:
   - Spectrum's `app.messages` yields the message.
   - `space.responding(...)` shows the typing indicator.
   - Builds `ChatRequest` `{ source: "imessage", senderId: message.sender.id, text: message.content.text }`.
   - `fetch(${BACKEND_URL}/chat, ...)` with `Authorization: Bearer ${BACKEND_API_KEY}`.
3. **`src/server.ts`**:
   - Auth middleware resolves the token to `"photon"`; logs the request.
   - JSON-parses the body and validates the three required string fields.
   - `identityKey = "imessage:+12174170109"`.
   - `turns = await store.get(identityKey)`.
   - `{ reply, appended } = await runAgent(turns, mcp, identityKey, text)`.
   - `turns.push(...appended)`; `truncateHistory(turns, MAX_TURNS)` if
     over the cap; `await store.set(identityKey, turns)`.
   - `replyText = reply || "(no reply)"`.
   - Returns `200 OK` with `{ ok: true, reply: replyText }`.
4. **`frontends/photon/index.ts`**:
   - Receives `200`, parses body, calls `message.reply(reply)`.
   - Spectrum delivers the message.

### Error paths

- **Backend down / network error**: `fetch` rejects in the frontend.
  Catch fires; user sees the "brain glitched" fallback. No state changes
  on the backend (no request reached it).
- **`401` from the backend** (token misconfigured): same fallback. The
  frontend logs the `401` for ops.
- **`500` from the backend** (agent threw, MCP disconnected, etc.):
  same fallback. The backend already logs the underlying error.
- **`200` with `(no reply)` reply**: the user sees `"(no reply)"`. Same
  as today's behavior.

## Configuration

### Backend (`src/server.ts`)

| Var                     | Required                | Example                          | Purpose                       |
| ----------------------- | ----------------------- | -------------------------------- | ----------------------------- |
| `BACKEND_PORT`          | no (default `3000`)     | `3000`                           | HTTP listener port            |
| `BACKEND_API_KEYS`      | **yes**                 | `photon:abc123,webchat:def456`   | Frontend tokens, name:key pairs |
| `OPENROUTER_API_KEY`    | **yes**                 | (existing)                       | LLM provider                  |
| `FAST_MCP_SERVER_PATH`  | no (existing default)   | `/home/.../fast-mcp/dist/server.js` | MCP server path             |
| `FAST_MCP_COMMAND`      | no (existing default)   | `node`                           | MCP server command            |

### Frontend (`frontends/photon/index.ts`)

| Var                | Required | Example                  | Purpose                              |
| ------------------ | -------- | ------------------------ | ------------------------------------ |
| `PROJECT_ID`       | **yes**  | (existing)               | Spectrum project                     |
| `PROJECT_SECRET`   | **yes**  | (existing)               | Spectrum project                     |
| `BACKEND_URL`      | **yes**  | `http://localhost:3000`  | Where to find the backend            |
| `BACKEND_API_KEY`  | **yes**  | `abc123`                 | The photon-specific bearer token (matches a value in the backend's `BACKEND_API_KEYS`) |

Local development uses one `.env` at the repo root with all of the above.
Bun loads it for both processes. When the backend eventually moves to a
separate host, each side gets its own subset.

## Testing

### Existing tests, unchanged

- `tests/history.test.ts` — `truncateHistory()`.
- `tests/reply.test.ts` — `chooseReply()` and `ABORTED_SPEND_REPLY`.
- `tests/mcp-options.test.ts` — `requestOptionsForTool()`.

These cover pure functions in `src/agent.ts`, `src/history.ts`, and
`src/mcp.ts`, none of which change.

### New tests

- `tests/store.test.ts`:
  - `get()` on a missing key returns `[]`.
  - `set()` then `get()` round-trips the same array.
  - Two keys with the same `senderId` but different `source` (e.g.,
    `imessage:abc` vs `google:abc`) don't collide.
- `tests/auth.test.ts`:
  - Pure helper `parseApiKeys(env: string): Map<string, string>` extracted
    from `src/server.ts`.
  - Empty string → empty map.
  - One `name:token` → one entry.
  - Multiple comma-separated → multiple entries.
  - Malformed entries (missing `:`, empty name, empty token) are skipped.

### Updated test

- `tests/smoke.ts` updated to talk to the backend over HTTP (`fetch`
  against `http://localhost:3000/chat`) instead of importing `runAgent`
  directly. Becomes a true end-to-end integration test, but still
  requires both the backend and fast-mcp to be running.

No mocked-MCP server-level integration test for v1.

## Implementation order

Each step lands a working state. The system isn't broken by any
intermediate step until step 4, which is the cutover.

1. **`shared/wire.ts`** — type definitions only. Locks the contract; no
   runtime change yet.
2. **`src/store.ts`** with the `HistoryStore` interface and
   `InMemoryHistoryStore`. New `tests/store.test.ts`. Standalone, doesn't
   touch existing code.
3. **`src/server.ts`** with `Bun.serve()`, auth middleware, `/chat` and
   `/health` handlers. New `tests/auth.test.ts` for `parseApiKeys()`. The
   server is functional and can be run independently, but nothing's
   calling it yet.
4. **Cutover.** Move `index.ts` to `frontends/photon/index.ts` and
   rewrite as the HTTP client. Replace the existing `start` and `dev`
   scripts in `package.json` with a backend pair and a photon pair:
   `start:backend` / `dev:backend` (running `src/server.ts`) and
   `start:photon` / `dev:photon` (running `frontends/photon/index.ts`).
   Local development requires two terminals during this transition.
5. **Update `tests/smoke.ts`** to talk to the backend over HTTP.
6. **Note unused frontend dependencies** (`@modelcontextprotocol/sdk`,
   `@mariozechner/pi-ai`, `@mariozechner/pi-agent-core`, `zod`) for the
   eventual repo split. They stay listed in this repo's `package.json`
   since the backend still needs them; just no longer imported from the
   frontend file.

## Future work (out of scope)

- **Persistent history.** Drop in a SQLite or Postgres `HistoryStore`
  implementation. Concurrent-request safety becomes a real concern at
  this point (today's read-modify-write is fine for in-memory + one
  message at a time per user).
- **Account linking.** Backend grows a `users` table mapping a canonical
  user ID to multiple identity keys. `/chat` resolves the canonical ID
  before loading history.
- **Backend identity verification.** Frontends forward verifiable tokens
  (Google ID tokens, etc.); the backend validates against the provider's
  JWKS and derives the identity key server-side.
- **Streaming responses.** Promote `/chat` to SSE or chunked
  transfer-encoding so frontends with richer UIs can show partial
  output.
- **Multi-host deployment.** Move the backend to its own host with
  HTTPS, observability, and proper secret management. The wire protocol
  doesn't change.
- **Web chat frontend.** Likely its own repo (Next.js with Google auth).
  Server-side proxy route holds the bearer token; browser sees only
  session cookies.
