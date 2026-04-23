# "fast!" echo agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Bun + TypeScript agent that replies to every incoming iMessage on a Photon Spectrum line with `fast! ` followed by the sender's text.

**Architecture:** One long-running Bun process. Uses `spectrum-ts` with the `imessage` provider. Async-iterates over `app.messages`, calls `message.reply(\`fast! ${text}\`)` inside `space.responding(...)`. Credentials come from `.env`. No tests, no CI, no deploy.

**Tech Stack:** Bun (latest), TypeScript (strict), `spectrum-ts`, `@types/bun`.

**TDD note:** The spec explicitly excludes unit tests (`docs/superpowers/specs/2026-04-24-fast-echo-agent-design.md`, "Out of scope"). The echo logic is `\`fast! ${text}\`` — mocking the SDK to unit-test that is ceremony, not coverage. **Verification is a live smoke test: text the configured line from a real device and confirm the reply.** Steps below reflect that: each task ends with a concrete verification command or manual check, and commits happen after verification.

---

## Task 1: Scaffold Bun project

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `.gitignore`

- [ ] **Step 1: Create `package.json`**

Create file `package.json` with this exact content:

```json
{
  "name": "photon-agent",
  "module": "index.ts",
  "type": "module",
  "private": true,
  "scripts": {
    "start": "bun run index.ts",
    "dev": "bun run --watch index.ts",
    "typecheck": "bunx tsc --noEmit"
  },
  "dependencies": {},
  "devDependencies": {
    "@types/bun": "latest",
    "typescript": "^5"
  }
}
```

- [ ] **Step 2: Create `tsconfig.json`**

Create file `tsconfig.json` with this exact content (Bun's recommended strict config):

```json
{
  "compilerOptions": {
    "lib": ["ESNext"],
    "target": "ESNext",
    "module": "ESNext",
    "moduleDetection": "force",
    "allowJs": false,
    "moduleResolution": "bundler",
    "allowImportingTsExtensions": true,
    "verbatimModuleSyntax": true,
    "noEmit": true,
    "strict": true,
    "skipLibCheck": true,
    "noFallthroughCasesInSwitch": true,
    "types": ["bun"]
  },
  "include": ["**/*.ts"],
  "exclude": ["node_modules"]
}
```

- [ ] **Step 3: Create `.gitignore`**

Create file `.gitignore` with this exact content:

```
node_modules/
.env
*.log
.DS_Store
```

(Note: `bun.lock` is intentionally **not** ignored — Bun recommends committing it.)

- [ ] **Step 4: Verify scaffolding**

Run: `ls -1`
Expected output includes: `docs`, `package.json`, `tsconfig.json`, `.gitignore`

- [ ] **Step 5: Commit**

```bash
git add package.json tsconfig.json .gitignore
git commit -m "chore: scaffold bun + typescript project"
```

---

## Task 2: Install `spectrum-ts` and dev deps

**Files:**
- Modify: `package.json` (via `bun add`)
- Create: `bun.lock`
- Create: `node_modules/` (not committed)

- [ ] **Step 1: Install `spectrum-ts`**

Run: `bun add spectrum-ts`
Expected: exits 0, adds a version pin under `dependencies` in `package.json`, creates `bun.lock`.

- [ ] **Step 2: Install dev deps**

Run: `bun add -d @types/bun typescript`
Expected: exits 0, entries appear under `devDependencies` in `package.json`.

- [ ] **Step 3: Confirm install resolved**

Run: `bun pm ls | head -20`
Expected output includes a `spectrum-ts@<version>` line.

- [ ] **Step 4: Skip typecheck for now**

`tsc --noEmit` fails with `TS18003` when zero `.ts` files exist, because `tsconfig.json` has `include: ["**/*.ts"]`. This is expected. Typecheck will first run meaningfully after Task 5 creates `index.ts`. Do not modify `tsconfig.json` to work around this.

- [ ] **Step 5: Commit**

```bash
git add package.json bun.lock
git commit -m "chore: install spectrum-ts and dev dependencies"
```

---

## Task 3: Resolve SDK uncertainties from installed types

**Purpose:** The spec flagged three unknowns (incoming text field name, `imessage.config()` args, `space.responding()` shape). Resolve them by reading the installed `.d.ts` types before writing `index.ts`. No files created this task — findings get applied in Task 4.

**Files:**
- Read: `node_modules/spectrum-ts/package.json`
- Read: the `.d.ts` file(s) referenced by the package's `types`/`exports` entries.

- [ ] **Step 1: Find the types entry**

Run: `cat node_modules/spectrum-ts/package.json | head -80`
Look for the `types`, `main`, and `exports` fields — these point at the `.d.ts` files.

- [ ] **Step 2: Read the core `Spectrum` type**

Find the `.d.ts` corresponding to the root export (usually `dist/index.d.ts` or similar). Read it and locate:

1. The type of `Spectrum(...)` — confirm the constructor options include `projectId`, `projectSecret`, `providers`.
2. The type of `app.messages` — an `AsyncIterable<[Space, Message]>` or similar. Identify the message type name (e.g. `Message`, `IncomingMessage`, etc.).
3. The shape of that message type — **what is the field that holds the text body?** Candidates in order of likelihood: `text`, `content`, `body`, `data.text`.

Write the answer here in the task file (or in a scratch note):
- Incoming text field: `__________` (fill in)

- [ ] **Step 3: Read the iMessage provider export**

Find the `.d.ts` for `spectrum-ts/providers/imessage`. Confirm:
1. `imessage.config(...)` — does it accept zero args (auto-pick line from project), or require a line ID? Note the signature.
2. `space.responding(fn)` — confirm it takes an async callback.

- [ ] **Step 4: Verify no ambiguity remains**

You should now be able to write `index.ts` without guessing. If any of the three unknowns is still unclear, stop and re-read the types — do not guess in Task 4.

- [ ] **Step 5: No commit**

This task produces no file changes. Nothing to commit.

---

## Task 4: Create env files

**Files:**
- Create: `.env.example`
- Create: `.env` (local-only, gitignored — user-provided values)

- [ ] **Step 1: Create `.env.example`**

Create file `.env.example` with this exact content:

```
PROJECT_ID=
PROJECT_SECRET=
```

- [ ] **Step 2: Create `.env` with real credentials**

Create file `.env` with the user's actual Photon credentials:

```
PROJECT_ID=<user's project id from app.photon.codes>
PROJECT_SECRET=<user's project secret from app.photon.codes>
```

If the user has not yet provided these, pause and ask. Do NOT commit `.env`.

- [ ] **Step 3: Confirm `.env` is ignored**

Run: `git status --porcelain .env`
Expected output: empty (the file is ignored by `.gitignore`).

Run: `git check-ignore -v .env`
Expected: a line showing `.gitignore` matched `.env`.

- [ ] **Step 4: Commit only `.env.example`**

```bash
git add .env.example
git commit -m "chore: add .env.example template"
```

---

## Task 5: Implement `index.ts`

**Files:**
- Create: `index.ts`

- [ ] **Step 1: Write `index.ts`**

Create file `index.ts` with the exact content below. Notes:

- `message.content` is a discriminated union. Text lives at `message.content.text` only when `message.content.type === "text"`. Non-text inbound (images, reactions, etc.) is skipped — replying `fast! ` to a sticker is silly.
- `Spectrum({ projectId, projectSecret, ... })` requires both fields as `string`; TS narrows after the `if` guard so no non-null assertion is needed.
- `imessage.config()` with no args selects the project's default cloud iMessage line.
- `space.responding(fn)` takes a zero-arg callback returning `Promise<T>`.

```ts
import { Spectrum } from "spectrum-ts";
import { imessage } from "spectrum-ts/providers/imessage";

const projectId = process.env.PROJECT_ID;
const projectSecret = process.env.PROJECT_SECRET;

if (!projectId || !projectSecret) {
  console.error("Missing PROJECT_ID or PROJECT_SECRET in environment");
  process.exit(1);
}

const app = await Spectrum({
  projectId,
  projectSecret,
  providers: [imessage.config()],
});

console.log("fast! agent listening for iMessages…");

for await (const [space, message] of app.messages) {
  await space.responding(async () => {
    if (message.content.type !== "text") return;
    await message.reply(`fast! ${message.content.text}`);
  });
}
```

- [ ] **Step 2: Typecheck**

Run: `bun run typecheck`
Expected: exits 0 with no errors.

If typecheck fails, re-read the types under `node_modules/spectrum-ts/dist/` and adjust — do NOT weaken `tsconfig.json`. Re-run until clean.

- [ ] **Step 3: Commit**

```bash
git add index.ts
git commit -m "feat: implement fast! echo agent"
```

---

## Task 6: Live smoke test

**Files:** none created. Verification only.

- [ ] **Step 1: Start the agent**

Run: `bun run start`
Expected stdout: `fast! agent listening for iMessages…`
The process should stay running. Any connection error here indicates bad credentials or an unconfigured line — fix before proceeding.

- [ ] **Step 2: Send a test message**

From an iMessage-capable device, text the project's iMessage line (phone number visible in app.photon.codes → **Lines**). Send the text: `hello`

- [ ] **Step 3: Confirm reply**

Expected: within ~5 seconds, the sender receives an iMessage reply reading exactly `fast! hello`.

Also check the agent's terminal output for any errors. If the reply does not arrive:
- Confirm the line in the dashboard shows the message was received.
- Check that `message.text` in the code matches what Task 3 resolved.
- Add a `console.log(message)` above the reply line, restart, re-send, inspect the structure.

- [ ] **Step 4: Send a second message to confirm loop works**

Send: `testing again`
Expected reply: `fast! testing again`

- [ ] **Step 5: Confirm no echo loop**

Watch the terminal for ~30 seconds after the reply lands. The agent should **not** receive its own outbound `fast! ...` message back through `app.messages`. If it does, stop the agent and add a sender-identity guard (out of scope for this plan; raise with user).

- [ ] **Step 6: Stop the agent**

Press `Ctrl+C` in the terminal running `bun run start`.

- [ ] **Step 7: No commit**

No file changes this task.

---

## Task 7: Write README

**Files:**
- Create: `README.md`

- [ ] **Step 1: Create `README.md`**

Create file `README.md` with this exact content:

````markdown
# photon-agent

A minimal Spectrum agent that replies to every incoming iMessage with `fast! ` followed by the original message.

## Prerequisites

- [Bun](https://bun.sh) installed.
- A [Photon](https://app.photon.codes) project with an iMessage line configured.

## Setup

1. Copy the env template and fill in your credentials:

   ```bash
   cp .env.example .env
   # then edit .env and paste in PROJECT_ID and PROJECT_SECRET
   ```

2. Install deps:

   ```bash
   bun install
   ```

## Run

```bash
bun run start
```

Text your project's iMessage line — the phone number is visible in [app.photon.codes](https://app.photon.codes) under **Lines**. You'll get back `fast! <whatever you sent>`.
````

- [ ] **Step 2: Commit**

```bash
git add README.md
git commit -m "docs: add README with setup and run instructions"
```

---

## Final checklist

- [ ] `bun run typecheck` exits 0
- [ ] `bun run start` boots and prints the listening line
- [ ] A real iMessage to the configured line produces `fast! <text>`
- [ ] No echo loop observed
- [ ] `git status` is clean
- [ ] `.env` is not committed (verify with `git log --all --full-history -- .env`)
