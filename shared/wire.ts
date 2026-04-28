export type ChatRequest = {
  source: string;        // "imessage", "google", etc.
  senderId: string;      // namespace-local stable id
  text: string;          // the user's message
};

export type ChatResponse =
  | { ok: true; reply: string }
  | { ok: false; error: string };
