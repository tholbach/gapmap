/** Security-relevant events as one JSON line each, for the operator's log tooling. Never log cookies, tokens or secrets. */
export function securityLog(event: string, fields: Record<string, unknown> = {}) {
  if (process.env.VITEST || process.env.GAPMAP_QUIET_LOG) return;
  console.warn(JSON.stringify({ t: new Date().toISOString(), event, ...fields }));
}
