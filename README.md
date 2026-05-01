# photon-agent

A shopping assistant for the **Fast Shop** marketplace. The agent receives user messages over iMessage (via [Spectrum](https://photon.codes)), runs an LLM tool-use loop backed by an [MCP](https://modelcontextprotocol.io) server (`fast-mcp`) that exposes search / browse / quote / order / wallet tools, and replies in plain text.

## Architecture

The repo is split into two processes that talk over HTTP:

```
iMessage ──► Photon frontend ──HTTP /chat──► Backend ──MCP stdio──► fast-mcp
            (Spectrum + iMessage)            (Bun + pi-agent-core)
                                                   │
                                                   └──► OpenRouter (LLM)
```

- **Backend** (`src/server.ts`) — Bun HTTP server. Runs the agent loop, owns conversation history (in-memory, keyed by `source:senderId`), connects to `fast-mcp` over stdio, and calls an LLM through OpenRouter via `pi-ai` / `pi-agent-core`. Authenticates frontends with bearer tokens.
- **Photon frontend** (`frontends/photon/index.ts`) — Subscribes to inbound iMessage events through Spectrum, posts each message to the backend's `/chat`, and replies with the response.
- **Shared wire format** (`shared/wire.ts`) — `ChatRequest` / `ChatResponse` types used by both sides.

The system prompt and hard rules (scope, spend confirmation, key-handling, plain-text output) live in `src/agent.ts`.

## Prerequisites

- [Bun](https://bun.sh) >= 1.3
- A running [`fast-mcp`](https://github.com/yzhang90/fast-mcp) checkout (the backend spawns its `dist/server.js` over stdio)
- An [OpenRouter](https://openrouter.ai) API key
- A [Photon / Spectrum](https://app.photon.codes) project with iMessage configured (project id + secret)

## Setup

```bash
bun install
cp .env.example .env
```

Fill in `.env`. The minimum to boot both processes:

| Variable                  | Used by   | Notes                                                                 |
|---------------------------|-----------|-----------------------------------------------------------------------|
| `OPENROUTER_API_KEY`      | backend   | Required — backend exits on startup if unset.                         |
| `BACKEND_API_KEYS`        | backend   | `name:token,name:token` map of allowed frontends. Generate tokens with `openssl rand -hex 32`. |
| `BACKEND_PORT`            | backend   | Default `3000`.                                                       |
| `BACKEND_MODEL`           | backend   | OpenRouter model id. Default `anthropic/claude-sonnet-4.6`.           |
| `FAST_MCP_SERVER_PATH`    | backend   | Absolute path to `fast-mcp/dist/server.js`. Defaults to a hardcoded local path in `src/mcp.ts` — override if your checkout lives elsewhere. |
| `FAST_MCP_COMMAND`        | backend   | Launcher for the MCP server. Default `node`.                          |
| `SPECTRUM_PROJECT_ID`     | photon    | From `app.photon.codes`.                                              |
| `SPECTRUM_PROJECT_SECRET` | photon    | From `app.photon.codes`.                                              |
| `BACKEND_URL`             | photon    | Where the backend is reachable. Default `http://localhost:3000`.      |
| `BACKEND_API_KEY`         | photon    | This frontend's bearer token. Must match a value in the backend's `BACKEND_API_KEYS` map. |

Bun loads `.env` automatically when run from the repo root, so both processes pick up the same file.

## Run

In two terminals:

```bash
# Terminal 1 — backend (HTTP server on $BACKEND_PORT)
bun run start:backend
# or with hot reload:
bun run dev:backend
```

```bash
# Terminal 2 — photon frontend (iMessage bridge)
bun run start:photon
# or with hot reload:
bun run dev:photon
```

The backend logs `connected to fast-mcp` and `backend listening on http://localhost:3000` once ready. The photon frontend logs `photon frontend listening; backend at <BACKEND_URL>`.

### Health check

```bash
curl http://localhost:3000/health
# {"ok":true,"mcp":"connected"}
```

### Calling `/chat` directly

```bash
curl -X POST http://localhost:3000/chat \
  -H "Authorization: Bearer $BACKEND_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"source":"imessage","senderId":"user-1","text":"find me wireless earbuds under $100"}'
```

`source:senderId` is the conversation key — reusing it preserves history; changing it starts a fresh thread.

## Type checking

```bash
bun run typecheck
```
