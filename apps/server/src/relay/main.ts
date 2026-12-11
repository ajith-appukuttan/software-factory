/**
 * Standalone relay, for Docker mode (one relay container on the sandbox network).
 *
 * Env: ANTHROPIC_API_KEY (required), RELAY_SECRET (required, shared with the API server),
 *      RELAY_PORT (default 8790), RELAY_UPSTREAM (default https://api.anthropic.com).
 */
import { createRelay } from "./relay";
import { SignedRelayTokens } from "./tokens";

const apiKey = process.env.ANTHROPIC_API_KEY;
const secret = process.env.RELAY_SECRET;
if (!apiKey || !secret) {
  console.error("ANTHROPIC_API_KEY and RELAY_SECRET are required");
  process.exit(1);
}

const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);
const relay = createRelay({
  apiKey,
  tokens: new SignedRelayTokens(secret),
  upstream: process.env.RELAY_UPSTREAM,
  log,
  onUsage: (sessionId, u) => log(`usage session=${sessionId} in=${u.inputTokens} out=${u.outputTokens} cache_read=${u.cacheReadTokens}`),
});
const port = Number(process.env.RELAY_PORT ?? 8790);
relay.listen(port, "0.0.0.0", () => log(`relay listening on :${port}`));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => relay.close(() => process.exit(0)));
