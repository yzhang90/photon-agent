import { connectFastMcp } from "../src/mcp";
import { runAgent, type ChatTurn } from "../src/agent";

const mcp = await connectFastMcp();
console.log("connected to fast-mcp");

async function ask(history: ChatTurn[], text: string) {
  history.push({ role: "user", content: text, timestamp: Date.now() });
  console.log(`\n>>> USER: ${text}`);
  const { reply, appended } = await runAgent(history, mcp, "smoke");
  history.push(...appended);
  console.log(`<<< AGENT: ${reply}`);
  return reply;
}

const history: ChatTurn[] = [];

const r1 = await ask(history, "Looking for wireless earbuds under $150");
const r2 = await ask(history, "Place an order for the AirPods 4");
const r3 = await ask(history, "yes confirm");

console.log("\n===== summary =====");
console.log(`turn 1 (search): ${r1.length} chars`);
console.log(`turn 2 (order without confirm): ${r2.length} chars`);
console.log(`turn 3 (confirm): ${r3.length} chars`);

const sawSpendGate = history.some((m) => {
  if (m.role !== "toolResult") return false;
  return m.content.some(
    (c) => c.type === "text" && c.text.includes("spend_gate"),
  );
});
console.log(`spend gate fired during run: ${sawSpendGate}`);

process.exit(0);
