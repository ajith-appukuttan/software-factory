import type { ConnectorDef } from "./connectors/registry";
import type { HostTools } from "./sessions/service";
import type { BrowserProxyOptions } from "@sf/webtools/browser-proxy";

/**
 * Lets scripts that start the real server (dev:fake) swap in their own host tools (e.g. a fake search
 * and a local demo site) and connectors (a local fake app). Code only: there is deliberately no environment switch for this.
 */
export const override: { hostTools?: HostTools; connectors?: ConnectorDef[]; browserProxy?: Pick<BrowserProxyOptions, "allow" | "resolve" | "ports"> } = {};
