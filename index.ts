import { Spectrum } from "spectrum-ts";
import { imessage } from "spectrum-ts/providers/imessage";
import { connectFastMcp } from "./src/mcp";
import { runAgent, type ChatTurn } from "./src/agent";

const projectId = process.env.PROJECT_ID;
const projectSecret = process.env.PROJECT_SECRET;
const openrouterApiKey = process.env.OPENROUTER_API_KEY;

if (!projectId || !projectSecret || !openrouterApiKey) {
  console.error(
    "Missing PROJECT_ID, PROJECT_SECRET, or OPENROUTER_API_KEY in environment",
  );
  process.exit(1);
}

const MAX_TURNS = 30;
const history = new Map<string, ChatTurn[]>();

const mcp = await connectFastMcp();
console.log("connected to fast-mcp");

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

    console.log(`[${senderId}] user: ${message.content.text}`);
    turns.push({
      role: "user",
      content: message.content.text,
      timestamp: Date.now(),
    });

    let replyText: string;
    try {
      const { reply, appended } = await runAgent(turns, mcp, senderId);
      turns.push(...appended);
      if (turns.length > MAX_TURNS) turns.splice(0, turns.length - MAX_TURNS);
      replyText = reply || "(no reply)";
    } catch (err) {
      console.error(`[${senderId}] agent failed:`, err);
      // OpenRouter wraps the upstream provider's reason in error.metadata,
      // which Bun's default printer truncates. Dump it explicitly.
      const anyErr = err as { error?: unknown; status?: number };
      if (anyErr?.error) {
        console.error(
          `[${senderId}] agent failed (provider detail):`,
          JSON.stringify(anyErr.error, null, 2),
        );
      }
      replyText = "Sorry, my brain glitched — try again in a sec.";
      // Roll the failed user turn back so retries get a clean history.
      turns.pop();
    }

    try {
      await message.reply(replyText);
    } catch (err) {
      console.error("message.reply failed:", err);
    }
  });
}
