import { z } from "zod";
import OpenAI from "openai";

export const Intent = z
  .object({
    action: z.enum(["search", "order", "unclear"]),
    product: z.string().nullable(),
    quantity: z.number().int().positive().default(1),
    constraints: z.string().default(""),
  })
  .refine(
    (i) => i.action === "unclear" || (i.product !== null && i.product.length > 0),
    { message: "product must be a non-empty string when action is search or order" },
  );

export type Intent = z.infer<typeof Intent>;

export type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

const SYSTEM_PROMPT = `You are a shopping intent parser. Given the user's latest message (with prior turns for context), output ONLY a JSON object with this shape:

  { "action": "search" | "order" | "unclear",
    "product": string | null,
    "quantity": integer >= 1,
    "constraints": string }

Rules:
- "order" = the user gives an explicit commit-to-purchase command, typically about a product already mentioned in prior turns. Examples: "order it", "place the order", "yes, buy it", "go ahead and order that one".
- "search" = the user expresses wanting to find, see, or eventually buy something, WITHOUT an explicit commit command. This is the default. Examples: "find X", "look for X", "show me X", "what's the price of X", "I want to buy X", "I'd like to get X", "I'm looking for X", "I need a new X", "any X under $50?".
- "unclear" = message is not a shopping request (greetings, chit-chat, ambiguous follow-ups with no prior context).
- When ambiguous between "search" and "order", prefer "search" — users typically want to see options before committing to a purchase.
- Use prior turns to resolve references like "that one", "same as last time", "make it 2 instead".
- Default quantity to 1 when unspecified.
- Put everything else (price caps, colors, brands, notes) in "constraints" as a short phrase. Empty string if none.
- product is null ONLY when action is "unclear".`;

const client = new OpenAI({
  baseURL: "https://openrouter.ai/api/v1",
  apiKey: process.env.OPENROUTER_API_KEY,
});

async function callOnce(history: ChatMessage[]): Promise<Intent> {
  const response = await client.chat.completions.create({
    model: "anthropic/claude-haiku-4.5",
    response_format: { type: "json_object" },
    messages: [{ role: "system", content: SYSTEM_PROMPT }, ...history],
  });

  const content = response.choices[0]?.message?.content;
  if (!content) throw new Error("OpenRouter returned empty content");

  // Claude via OpenRouter often wraps JSON in ```json … ``` fences despite
  // response_format: json_object. Extract the first {…} body before parsing.
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start === -1 || end <= start) {
    throw new Error(`No JSON object in response: ${content}`);
  }
  return Intent.parse(JSON.parse(content.slice(start, end + 1)));
}

export async function parseIntent(history: ChatMessage[]): Promise<Intent> {
  try {
    return await callOnce(history);
  } catch (err) {
    console.error("parseIntent: first attempt failed, retrying once:", err);
    return await callOnce(history);
  }
}
