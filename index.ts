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

    console.log(`[${senderId}] history:`, turns);

    let replyText: string;
    try {
      const intent = await parseIntent(turns);
      console.log(`[${senderId}] parsed intent:`, intent);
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
