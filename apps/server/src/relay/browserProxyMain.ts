/**
 * Standalone browser proxy, for Docker mode (on the sandbox network and the outside network). The sandbox
 * browsers' only way to the web: per-session credentials (the signed relay token), public addresses only,
 * every host visited logged.
 *
 * Env: RELAY_SECRET (required, shared with the API server), BROWSER_PROXY_PORT (default 3129).
 */
import { BrowserProxy } from "@sf/webtools/browser-proxy";
import { SignedRelayTokens } from "./tokens";

const secret = process.env.RELAY_SECRET;
if (!secret) {
  console.error("RELAY_SECRET is required");
  process.exit(1);
}
const tokens = new SignedRelayTokens(secret);
const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);
const proxy = new BrowserProxy({
  authenticate: (u, p) => (u === "sandbox" ? tokens.lookup(p) : undefined),
  onVisit: (sessionId, host) => log(`visit session=${sessionId} host=${host}`),
  log,
});
const port = Number(process.env.BROWSER_PROXY_PORT ?? 3129);
await proxy.listen(port, "0.0.0.0");
log(`browser proxy listening on :${port}`);
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => void proxy.close().then(() => process.exit(0)));
