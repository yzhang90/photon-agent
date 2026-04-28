import { test, expect } from "bun:test";
import type { ChatTurn } from "../src/agent";
import { InMemoryHistoryStore } from "../src/store";

const userTurn = (text: string, t: number): ChatTurn => ({
  role: "user",
  content: text,
  timestamp: t,
});

test("get on a missing key returns an empty array", async () => {
  const store = new InMemoryHistoryStore();
  expect(await store.get("imessage:nobody")).toEqual([]);
});

test("set then get round-trips the same turns", async () => {
  const store = new InMemoryHistoryStore();
  const turns: ChatTurn[] = [userTurn("hi", 1), userTurn("again", 2)];
  await store.set("imessage:user1", turns);
  expect(await store.get("imessage:user1")).toEqual(turns);
});

test("two keys with the same senderId but different source do not collide", async () => {
  const store = new InMemoryHistoryStore();
  const imessageTurns: ChatTurn[] = [userTurn("from imessage", 1)];
  const googleTurns: ChatTurn[] = [userTurn("from google", 2)];
  await store.set("imessage:abc", imessageTurns);
  await store.set("google:abc", googleTurns);
  expect(await store.get("imessage:abc")).toEqual(imessageTurns);
  expect(await store.get("google:abc")).toEqual(googleTurns);
});

test("set overwrites previous turns at the same key", async () => {
  const store = new InMemoryHistoryStore();
  await store.set("imessage:user1", [userTurn("first", 1)]);
  await store.set("imessage:user1", [userTurn("second", 2)]);
  expect(await store.get("imessage:user1")).toEqual([userTurn("second", 2)]);
});

test("get returns a copy: mutating the returned array does not affect the store", async () => {
  const store = new InMemoryHistoryStore();
  await store.set("imessage:user1", [userTurn("first", 1)]);
  const got = await store.get("imessage:user1");
  got.push(userTurn("rogue mutation", 999));
  expect(await store.get("imessage:user1")).toEqual([userTurn("first", 1)]);
});
