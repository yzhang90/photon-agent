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
