import { test, expect } from "bun:test";
import type { ChatTurn } from "../src/agent";
import { truncateHistory } from "../src/history";

const userMsg = (text: string, t: number): ChatTurn => ({
  role: "user",
  content: text,
  timestamp: t,
});

const assistantToolCall = (id: string, t: number): ChatTurn =>
  ({
    role: "assistant",
    content: [
      { type: "toolCall", id, name: "fast_shop_search", arguments: {} },
    ],
    api: "anthropic-messages",
    provider: "openrouter",
    model: "anthropic/claude-sonnet-4.6",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "toolUse",
    timestamp: t,
  } as ChatTurn);

const assistantText = (text: string, t: number): ChatTurn =>
  ({
    role: "assistant",
    content: [{ type: "text", text }],
    api: "anthropic-messages",
    provider: "openrouter",
    model: "anthropic/claude-sonnet-4.6",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: t,
  } as ChatTurn);

const toolResult = (id: string, t: number): ChatTurn => ({
  role: "toolResult",
  toolCallId: id,
  toolName: "fast_shop_search",
  content: [{ type: "text", text: "ok" }],
  isError: false,
  timestamp: t,
});

test("returns history unchanged when below cap", () => {
  const history: ChatTurn[] = [userMsg("hi", 1), assistantText("hello", 2)];
  expect(truncateHistory(history, 30)).toEqual(history);
});

test("drops leading orphaned toolResult after truncation", () => {
  // Pattern that produced the real 400: user/assistant(toolCall)/toolResult/...
  // Naive splice of the oldest 2 leaves toolResult at messages[0] — orphaned.
  const history: ChatTurn[] = [
    userMsg("search lipton", 1),
    assistantToolCall("toolu_A", 2),
    toolResult("toolu_A", 3),
    userMsg("more please", 4),
    assistantText("here you go", 5),
  ];
  const trimmed = truncateHistory(history, 3);
  expect(trimmed[0]?.role).toBe("user");
  expect(trimmed).toEqual([userMsg("more please", 4), assistantText("here you go", 5)]);
});

test("drops leading assistant message so history starts with user", () => {
  // After truncation we'd be left with [assistant(toolCall), toolResult, user, assistant].
  // Even though assistant+toolResult are paired, Anthropic requires the conversation
  // to start with a user turn — drop until we find one.
  const history: ChatTurn[] = [
    userMsg("first", 1),
    assistantToolCall("toolu_A", 2),
    toolResult("toolu_A", 3),
    userMsg("second", 4),
    assistantText("done", 5),
  ];
  const trimmed = truncateHistory(history, 4);
  expect(trimmed[0]?.role).toBe("user");
  expect(trimmed).toEqual([
    userMsg("second", 4),
    assistantText("done", 5),
  ]);
});

test("returns empty array when no user message survives", () => {
  const history: ChatTurn[] = [
    assistantToolCall("toolu_A", 1),
    toolResult("toolu_A", 2),
  ];
  expect(truncateHistory(history, 30)).toEqual([]);
});
