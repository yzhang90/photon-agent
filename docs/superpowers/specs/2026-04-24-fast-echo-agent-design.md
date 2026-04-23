# "fast!" echo agent — design

## Purpose

A minimal Spectrum agent that replies to every incoming iMessage with `fast! ` followed by the original message text. Built as a learning / demo project on top of a Photon Spectrum Pro account with an already-configured iMessage line.

## Scope

**In scope (v1):**
- Receive iMessage messages on the project's configured line.
- Reply with the string `fast! ` concatenated to the incoming text body.
- Run locally via `bun run index.ts`.

**Out of scope (v1):**
- SMS as an explicit, first-class channel. (Spectrum's iMessage provider may silently fall back to SMS when the recipient is not reachable on iMessage — the `im.addresses.checkAvailability` docs reference this. No configuration or code in this agent controls that behavior.)
- Tests, CI, containerization, deployment.
- Handling attachments, reactions, or rich content.
- Rate limiting, persistence, conversation state.
- Any AI / LLM call — this is a literal text echo.

## Architecture

One long-running Bun process. A single async iterator over `app.messages` is the whole control flow:

```
incoming iMessage
      │
      ▼
Spectrum cloud (authenticated via PROJECT_ID / PROJECT_SECRET)
      │
      ▼
spectrum-ts `imessage` provider → app.messages async iterator
      │
      ▼
handler: reply("fast! " + message.text)
      │
      ▼
Spectrum cloud → line → user's device
```

There are no other components, no HTTP server, no database.

## File layout

```
photon-agent/
├── index.ts          # entire agent, ~15 lines
├── package.json      # bun project metadata
├── tsconfig.json     # strict TS
├── .env              # PROJECT_ID, PROJECT_SECRET (gitignored)
├── .env.example      # committed template with empty values
├── .gitignore
├── README.md         # short run instructions + pointer to dashboard/Lines
└── docs/superpowers/specs/2026-04-24-fast-echo-agent-design.md
```

## Dependencies

- Runtime: **Bun** (latest).
- Production dep: **`spectrum-ts`** only.
- Dev dep: **`@types/bun`** for type support.
- Bun loads `.env` automatically — no `dotenv`.

## Code shape

```ts
// index.ts
import { Spectrum } from "spectrum-ts";
import { imessage } from "spectrum-ts/providers/imessage";

const app = await Spectrum({
  projectId: process.env.PROJECT_ID!,
  projectSecret: process.env.PROJECT_SECRET!,
  providers: [imessage.config()],
});

for await (const [space, message] of app.messages) {
  await space.responding(async () => {
    const text = message.text ?? "";
    await message.reply(`fast! ${text}`);
  });
}
```

### Behavior details

- **Startup:** if either env var is missing, Bun will fail at the non-null assertion; acceptable for v1 since we don't want to run misconfigured.
- **Self-loop:** Spectrum is assumed to not deliver the agent's own replies back through `app.messages`. If an echo loop appears in testing, add a sender-identity guard.
- **Empty / non-text messages:** the agent replies `fast! ` with an empty tail. No filtering in v1.

## Uncertainties to resolve during implementation

These will be verified against the actual `spectrum-ts` TypeScript types and adjusted inline; no design changes expected:

1. **Incoming text field name.** The docs quickstart shows `message.reply(...)` but not how to read the incoming body. Best guess: `message.text`. Could be `.content`, `.body`, `.data.text`, etc.
2. **`imessage.config()` arguments.** The quickstart calls it with no args; a configured line should be auto-picked via project credentials. If it requires a line ID, it will be surfaced at startup and pulled from `PROJECT_ID`'s line list.
3. **`space.responding(...)` semantics.** Docs show this wraps reply work. Assumed to manage typing indicators / acknowledgement. Kept as shown.

Each of these can be discovered by reading the installed package types after `bun install`.

## Config & running

1. Create `.env`:
   ```
   PROJECT_ID=...
   PROJECT_SECRET=...
   ```
   Both come from app.photon.codes.
2. `bun install`
3. `bun run index.ts` — process stays running.
4. From an iPhone / Mac, text the project's iMessage line phone number (visible in the Photon dashboard under **Lines**, or via `GET /projects/{projectId}/lines`).
5. Expect a reply of the form `fast! <your message>`.

## README

Short file with:
- One-line description.
- The four steps above.
- A note: "Text your project's iMessage line — find the number in app.photon.codes → Lines."

## Success criteria

- Running `bun run index.ts` with valid credentials stays up without error.
- Texting the configured line from an iMessage-capable device returns `fast! <text>` within a few seconds.
- No reply loop on the agent's own outbound messages.
