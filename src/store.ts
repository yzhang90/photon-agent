import type { ChatTurn } from "./agent";

export interface HistoryStore {
  get(identityKey: string): Promise<ChatTurn[]>;
  set(identityKey: string, turns: ChatTurn[]): Promise<void>;
}

export class InMemoryHistoryStore implements HistoryStore {
  private readonly map = new Map<string, ChatTurn[]>();

  async get(identityKey: string): Promise<ChatTurn[]> {
    // Return a shallow copy so callers can mutate the array (e.g. push
    // appended turns) without aliasing into our internal state. Callers
    // must call set() to persist the result.
    const stored = this.map.get(identityKey);
    return stored ? [...stored] : [];
  }

  async set(identityKey: string, turns: ChatTurn[]): Promise<void> {
    this.map.set(identityKey, turns);
  }
}
