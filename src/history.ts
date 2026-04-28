import type { ChatTurn } from "./agent";

/**
 * Cap conversation history at `maxTurns` while keeping the request well-formed.
 *
 * Naive `splice(0, n)` can leave a `toolResult` (or assistant tool_use) at index 0
 * with no preceding `tool_use` — Anthropic rejects that with
 * `messages.0.content.0: unexpected tool_use_id ...`. Drop leading messages until
 * the first one is a user turn.
 */
export function truncateHistory(
  turns: ChatTurn[],
  maxTurns: number,
): ChatTurn[] {
  const start = Math.max(0, turns.length - maxTurns);
  let i = start;
  while (i < turns.length && turns[i]!.role !== "user") i++;
  return turns.slice(i);
}
