import { test, expect } from "bun:test";
import {
  SPEND_TOOL_REQUEST_TIMEOUT_MS,
  requestOptionsForTool,
} from "../src/mcp";

test("non-spend tools get the abort signal forwarded", () => {
  const ctrl = new AbortController();
  const opts = requestOptionsForTool("fast_shop_search", ctrl.signal);
  expect(opts.signal).toBe(ctrl.signal);
  expect(opts.timeout).toBeUndefined();
});

test("spend tools omit the signal and get a longer per-request timeout", () => {
  const ctrl = new AbortController();
  const opts = requestOptionsForTool("fast_shop_create_order", ctrl.signal);
  expect(opts.signal).toBeUndefined();
  expect(opts.timeout).toBe(SPEND_TOOL_REQUEST_TIMEOUT_MS);
});

test("fast_wallet_send is treated as a spend tool too", () => {
  const ctrl = new AbortController();
  const opts = requestOptionsForTool("fast_wallet_send", ctrl.signal);
  expect(opts.signal).toBeUndefined();
  expect(opts.timeout).toBe(SPEND_TOOL_REQUEST_TIMEOUT_MS);
});
