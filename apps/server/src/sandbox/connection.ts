import type { Writable } from "node:stream";
import { RunnerMsg, encodeLine, readLines, type HostMsg } from "@sf/shared";

/**
 * The host's end of the runner protocol. Wraps a runner's stdin and stdout, validates
 * every message, and hands them out as an async stream.
 */
export class RunnerConnection {
  private readonly iter: AsyncIterator<RunnerMsg>;
  private closed = false;
  private readyVersion?: string;

  constructor(
    private readonly stdin: Writable,
    stdout: AsyncIterable<string | Uint8Array>,
    private readonly onBadLine: (line: string, err: unknown) => void = () => {},
  ) {
    this.iter = this.parse(stdout)[Symbol.asyncIterator]();
  }

  private async *parse(stdout: AsyncIterable<string | Uint8Array>): AsyncGenerator<RunnerMsg> {
    for await (const line of readLines(stdout)) {
      try {
        yield RunnerMsg.parse(JSON.parse(line));
      } catch (err) {
        this.onBadLine(line, err);
      }
    }
    this.closed = true;
  }

  send(msg: HostMsg): void {
    if (this.closed || this.stdin.destroyed || this.stdin.writableEnded) throw new Error("runner connection is closed");
    this.stdin.write(encodeLine(msg));
  }

  /** Next message, or null when the runner's stdout ends. */
  async next(): Promise<RunnerMsg | null> {
    const r = await this.iter.next();
    return r.done ? null : r.value;
  }

  /** Waits for the runner's ready message. */
  async ready(timeoutMs = 30_000): Promise<string> {
    if (this.readyVersion) return this.readyVersion;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new Error(`runner not ready after ${timeoutMs} ms`)), timeoutMs)));
    try {
      const msg = await Promise.race([this.next(), timeout]);
      if (!msg) throw new Error("runner exited before it was ready");
      if (msg.t !== "ready") throw new Error(`expected ready, got ${msg.t}`);
      this.readyVersion = msg.version;
      return msg.version;
    } finally {
      clearTimeout(timer);
    }
  }

  async *messages(): AsyncGenerator<RunnerMsg> {
    for (let m = await this.next(); m; m = await this.next()) yield m;
  }

  /** Closes the runner's stdin; the runner stops its run and exits. */
  end(): void {
    if (!this.stdin.writableEnded) this.stdin.end();
  }

  get isClosed() {
    return this.closed;
  }
}
