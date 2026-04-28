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
