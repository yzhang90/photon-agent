import { test, expect } from "bun:test";
import { ABORTED_SPEND_REPLY, chooseReply } from "../src/agent";

test("uses the model's reply when present", () => {
  expect(
    chooseReply({ reply: "ok", aborted: false, spendToolInvoked: false }),
  ).toBe("ok");
});

test("uses the model's reply even after an abort, if non-empty", () => {
  expect(
    chooseReply({ reply: "partial", aborted: true, spendToolInvoked: true }),
  ).toBe("partial");
});

test("returns the spend-aware fallback when aborted mid-spend with empty reply", () => {
  expect(
    chooseReply({ reply: "", aborted: true, spendToolInvoked: true }),
  ).toBe(ABORTED_SPEND_REPLY);
});

test("returns empty when aborted but no spend tool was involved", () => {
  expect(
    chooseReply({ reply: "", aborted: true, spendToolInvoked: false }),
  ).toBe("");
});

test("returns empty when reply is empty and run was not aborted", () => {
  expect(
    chooseReply({ reply: "", aborted: false, spendToolInvoked: true }),
  ).toBe("");
});
