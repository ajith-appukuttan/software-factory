import type { lookup as dnsLookup } from "node:dns";
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect, isIP, type AddressInfo, type Socket } from "node:net";
import { guardedLookup, publicOnly, type AddressCheck } from "./ssrf";

export interface BrowserProxyOptions {
  /** Session id for valid proxy credentials (username = session id, password = its token), else undefined. */
  authenticate: (username: string, password: string) => string | undefined;
  allow?: AddressCheck;
  resolve?: typeof dnsLookup;
  /** Ports the browser may reach. Default 80, 443, 8080, 8443; "any" for tests. */
  ports?: number[] | "any";
  /** Called once per host a session's browser reaches (the per-session visit log). */
  onVisit?: (sessionId: string, host: string) => void;
  log?: (m: string) => void;
}

const LOCAL_NAME = /^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i;

/**
 * The sandbox browser's only way out: an HTTP proxy (CONNECT for https) that requires per-session
 * credentials, reaches public addresses only (the same guard as web_fetch, checked on the address it
 * connects to), and logs the hosts each session visits. Shell tools in the sandbox don't use it.
 */
export class BrowserProxy {
  private server?: Server;
  private readonly sockets = new Set<Socket>();
  private readonly visited = new Map<string, Set<string>>();

  constructor(private readonly o: BrowserProxyOptions) {}

  /** Hosts a session's browser has reached so far. */
  visits(sessionId: string): string[] {
    return [...(this.visited.get(sessionId) ?? [])];
  }

  async listen(port = 0, host = "127.0.0.1"): Promise<string> {
    const server = createServer((req, res) => this.forward(req, res));
    server.on("connect", (req, socket: Socket, head) => this.tunnel(req, socket, head));
    server.on("connection", (s: Socket) => {
      this.sockets.add(s);
      s.on("close", () => this.sockets.delete(s));
    });
    await new Promise<void>((r) => server.listen(port, host, r));
    this.server = server;
    const a = server.address() as AddressInfo;
    return `http://${host}:${a.port}`;
  }

  async close() {
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }

  /** The session for this request's Proxy-Authorization, or undefined. */
  private session(req: IncomingMessage): string | undefined {
    const m = /^Basic\s+(.+)$/i.exec(req.headers["proxy-authorization"] ?? "");
    if (!m) return undefined;
    const raw = Buffer.from(m[1]!, "base64").toString("utf8");
    const i = raw.indexOf(":");
    return i > 0 ? this.o.authenticate(raw.slice(0, i), raw.slice(i + 1)) : undefined;
  }

  /** Why this host:port is refused, or undefined if it may be tried (DNS is checked at connect). */
  private refuse(host: string, port: number): string | undefined {
    const ports = this.o.ports ?? [80, 443, 8080, 8443];
    if (ports !== "any" && !ports.includes(port)) return `port ${port} isn't allowed`;
    const bare = host.replace(/^\[|\]$/g, "");
    if (LOCAL_NAME.test(bare)) return `${bare} is a local name`;
    if (isIP(bare) && !(this.o.allow ?? publicOnly)(bare, bare)) return `${bare} is a private or reserved address`;
    return undefined;
  }

  private note(sessionId: string, host: string) {
    let set = this.visited.get(sessionId);
    if (!set) this.visited.set(sessionId, (set = new Set()));
    if (!set.has(host)) {
      set.add(host);
      this.o.onVisit?.(sessionId, host);
    }
  }

  private tunnel(req: IncomingMessage, client: Socket, head: Buffer) {
    const deny = (status: string, why: string) => {
      client.end(`HTTP/1.1 ${status}\r\n${status.startsWith("407") ? 'Proxy-Authenticate: Basic realm="browser"\r\n' : ""}Content-Type: text/plain\r\nConnection: close\r\n\r\n${why}`);
    };
    const sessionId = this.session(req);
    if (!sessionId) return deny("407 Proxy Authentication Required", "proxy credentials required");
    const m = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(req.url ?? "");
    if (!m) return deny("400 Bad Request", "bad CONNECT target");
    const host = m[1]!;
    const port = Number(m[2]);
    const why = this.refuse(host, port);
    if (why) {
      this.o.log?.(`[browser-proxy] ${sessionId}: refused ${host}:${port} (${why})`);
      return deny("403 Forbidden", why);
    }
    const upstream = connect({ host: host.replace(/^\[|\]$/g, ""), port, lookup: guardedLookup(this.o.allow, this.o.resolve) as never });
    upstream.once("connect", () => {
      this.note(sessionId, host);
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.once("error", (err) => {
      this.o.log?.(`[browser-proxy] ${sessionId}: ${host}:${port} ${err.message}`);
      if (client.writable && !upstream.readable) deny("502 Bad Gateway", err.message);
      else client.destroy();
    });
    client.on("error", () => upstream.destroy());
  }

  /** Plain http:// requests (absolute URLs). */
  private forward(req: IncomingMessage, res: ServerResponse) {
    const sessionId = this.session(req);
    if (!sessionId) return res.writeHead(407, { "proxy-authenticate": 'Basic realm="browser"' }).end("proxy credentials required");
    let target: URL;
    try {
      target = new URL(req.url ?? "");
      if (target.protocol !== "http:") throw new Error();
    } catch {
      return res.writeHead(400).end("absolute http:// URL required");
    }
    const port = Number(target.port || 80);
    const why = this.refuse(target.hostname, port);
    // Marked, so the browser tool can tell a refusal from a site's own 403 page.
    if (why) return res.writeHead(403, { "content-type": "text/plain", "x-browser-proxy": "refused" }).end(why);
    const headers = { ...req.headers };
    delete headers["proxy-authorization"];
    delete headers["proxy-connection"];
    const up = httpRequest(
      { host: target.hostname.replace(/^\[|\]$/g, ""), port, method: req.method, path: `${target.pathname}${target.search}`, headers, lookup: guardedLookup(this.o.allow, this.o.resolve) as never },
      (upRes) => {
        this.note(sessionId, target.hostname);
        res.writeHead(upRes.statusCode ?? 502, upRes.headers);
        upRes.pipe(res);
      },
    );
    up.on("error", (err) => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain", "x-browser-proxy": "refused" }).end(err.message);
      else res.destroy();
    });
    req.pipe(up);
  }
}
