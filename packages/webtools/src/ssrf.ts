import { lookup as dnsLookup } from "node:dns";
import { BlockList, isIP } from "node:net";

/**
 * Addresses a fetch on the user's behalf must never reach: the host's own network, cloud metadata,
 * and anything non-routable. IPv4-mapped and NAT64 IPv6 forms are checked as their IPv4 address.
 */
const blocked = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, cloud metadata (169.254.169.254)
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24], // documentation
  ["192.168.0.0", 16],
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
] as const) blocked.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["fec0::", 10], // old site-local
  ["ff00::", 8], // multicast
  ["2001:db8::", 32], // documentation
  ["100::", 64], // discard
] as const) blocked.addSubnet(net, bits, "ipv6");

/** The IPv4 address hidden in an IPv6 one (::ffff:a.b.c.d, ::a.b.c.d, 64:ff9b::/96), if any. */
function embeddedIPv4(ip: string): string | null {
  const lower = ip.toLowerCase();
  const dotted = /^(?:::ffff:|::|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (dotted) return dotted[1]!;
  const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex) {
    const a = parseInt(hex[1]!, 16);
    const b = parseInt(hex[2]!, 16);
    return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  }
  return null;
}

/** True if a web fetch must not connect to this IP address. Anything that isn't an IP is blocked too. */
export function isBlockedAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return blocked.check(ip, "ipv4");
  if (v === 6) {
    const v4 = embeddedIPv4(ip);
    return v4 ? isBlockedAddress(v4) : blocked.check(ip, "ipv6");
  }
  return true;
}

export type AddressCheck = (ip: string, hostname: string) => boolean;
/** The default: public addresses only. Tests swap in their own. */
export const publicOnly: AddressCheck = (ip) => !isBlockedAddress(ip);

export class BlockedAddressError extends Error {
  constructor(public readonly host: string, public readonly address: string) {
    super(`${host} resolves to a private or reserved address (${address}); not fetched`);
  }
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | { address: string; family: number }[], family?: number) => void;

/**
 * A dns.lookup replacement for outgoing connections: resolves the name, refuses the connection if any
 * address is blocked, and connects to the address it checked (so a second DNS answer can't swap in a
 * private one). `resolve` is swappable for tests.
 */
export function guardedLookup(allow: AddressCheck = publicOnly, resolve: typeof dnsLookup = dnsLookup) {
  return (hostname: string, options: { all?: boolean; family?: number } | number, callback: LookupCallback) => {
    const opts = typeof options === "number" ? { family: options } : options ?? {};
    resolve(hostname, { all: true, family: opts.family ?? 0 }, (err, addresses) => {
      if (err) return callback(err, "");
      const list = addresses as unknown as { address: string; family: number }[];
      const bad = list.find((a) => !allow(a.address, hostname));
      if (bad || list.length === 0) {
        const e = new BlockedAddressError(hostname, bad?.address ?? "none") as Error & { code?: string };
        e.code = "EBLOCKED";
        return callback(e, "");
      }
      if (opts.all) return callback(null, list);
      callback(null, list[0]!.address, list[0]!.family);
    });
  };
}
