import type { ChatTurn } from "./agent";

export interface HistoryStore {
  get(identityKey: string): Promise<ChatTurn[]>;
  set(identityKey: string, turns: ChatTurn[]): Promise<void>;
}

export class InMemoryHistoryStore implements HistoryStore {
  private readonly map = new Map<string, ChatTurn[]>();

  async get(identityKey: string): Promise<ChatTurn[]> {
    return this.map.get(identityKey) ?? [];
  }

  async set(identityKey: string, turns: ChatTurn[]): Promise<void> {
    this.map.set(identityKey, turns);
  }
}
