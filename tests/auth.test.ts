import { test, expect } from "bun:test";
import { getAuthorizedFrontend, parseApiKeys } from "../src/auth";

// parseApiKeys

test("parseApiKeys: empty string yields an empty map", () => {
  expect(parseApiKeys("")).toEqual(new Map());
});

test("parseApiKeys: one name:token pair", () => {
  const result = parseApiKeys("photon:abc123");
  expect(result.get("abc123")).toBe("photon");
  expect(result.size).toBe(1);
});

test("parseApiKeys: multiple comma-separated pairs", () => {
  const result = parseApiKeys("photon:abc123,webchat:def456");
  expect(result.get("abc123")).toBe("photon");
  expect(result.get("def456")).toBe("webchat");
  expect(result.size).toBe(2);
});

test("parseApiKeys: skips entries without a colon", () => {
  const result = parseApiKeys("photon:abc,malformed,webchat:def");
  expect(result.get("abc")).toBe("photon");
  expect(result.get("def")).toBe("webchat");
  expect(result.size).toBe(2);
});

test("parseApiKeys: skips entries with empty name or empty token", () => {
  const result = parseApiKeys(":abc,photon:,webchat:def");
  expect(result.get("def")).toBe("webchat");
  expect(result.size).toBe(1);
});

// getAuthorizedFrontend

test("getAuthorizedFrontend: missing Authorization header → null", () => {
  const req = new Request("http://localhost/chat");
  const apiKeys = new Map([["abc", "photon"]]);
  expect(getAuthorizedFrontend(req, apiKeys)).toBeNull();
});

test("getAuthorizedFrontend: non-Bearer scheme → null", () => {
  const req = new Request("http://localhost/chat", {
    headers: { Authorization: "Basic abc" },
  });
  const apiKeys = new Map([["abc", "photon"]]);
  expect(getAuthorizedFrontend(req, apiKeys)).toBeNull();
});

test("getAuthorizedFrontend: unknown bearer token → null", () => {
  const req = new Request("http://localhost/chat", {
    headers: { Authorization: "Bearer unknown" },
  });
  const apiKeys = new Map([["abc", "photon"]]);
  expect(getAuthorizedFrontend(req, apiKeys)).toBeNull();
});

test("getAuthorizedFrontend: known bearer token returns frontend name", () => {
  const req = new Request("http://localhost/chat", {
    headers: { Authorization: "Bearer abc" },
  });
  const apiKeys = new Map([["abc", "photon"]]);
  expect(getAuthorizedFrontend(req, apiKeys)).toBe("photon");
});
