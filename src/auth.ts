/**
 * Parse a BACKEND_API_KEYS env value of the form "name:token,name:token,..."
 * into a Map<token, frontendName>. Malformed pairs are silently skipped so
 * a typo in one entry doesn't take down all auth.
 *
 * Tokens must not contain ':' or ','. Names must not contain ':' or ','.
 */
export function parseApiKeys(envValue: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const pair of envValue.split(",")) {
    const colonIdx = pair.indexOf(":");
    if (colonIdx <= 0 || colonIdx === pair.length - 1) continue;
    const name = pair.slice(0, colonIdx);
    const token = pair.slice(colonIdx + 1);
    if (!name || !token) continue;
    map.set(token, name);
  }
  return map;
}

/**
 * Extract a Bearer token from the Authorization header and look it up in
 * the configured key map. Returns the resolved frontend name on success,
 * or null on missing/malformed/unknown.
 */
export function getAuthorizedFrontend(
  req: Request,
  apiKeys: Map<string, string>,
): string | null {
  const auth = req.headers.get("Authorization");
  if (!auth || !auth.startsWith("Bearer ")) return null;
  const token = auth.slice("Bearer ".length);
  return apiKeys.get(token) ?? null;
}
