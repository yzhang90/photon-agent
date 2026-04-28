import { Spectrum } from "spectrum-ts";
import { imessage } from "spectrum-ts/providers/imessage";
import type { ChatRequest, ChatResponse } from "../../shared/wire";

const projectId = process.env.SPECTRUM_PROJECT_ID;
const projectSecret = process.env.SPECTRUM_PROJECT_SECRET;
const backendUrl = process.env.BACKEND_URL;
const backendApiKey = process.env.BACKEND_API_KEY;

if (!projectId || !projectSecret || !backendUrl || !backendApiKey) {
  console.error(
    "Missing SPECTRUM_PROJECT_ID, SPECTRUM_PROJECT_SECRET, BACKEND_URL, or BACKEND_API_KEY in environment",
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
