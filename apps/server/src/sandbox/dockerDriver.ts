import path from "node:path";
import { PassThrough, type Writable } from "node:stream";
import Docker from "dockerode";
import * as tar from "tar-fs";
import tarStream from "tar-stream";
import { RunnerConnection } from "./connection";
import { createWriteStream } from "node:fs";
import { assertOutputPath, assertSafeId, type Sandbox, type SandboxDriver, type StartOptions, AGENT_STATE_DIR } from "./types";

export interface DockerDriverOptions {
  image: string;
  /** Docker network the sandbox joins. It should only reach the relay and the egress proxy. */
  network: string;
  /** Container runtime, e.g. "runsc" for gVisor in production. */
  runtime?: string;
  memoryBytes?: number;
  cpus?: number;
  pidsLimit?: number;
  /** User the runner runs as. Defaults to the image's user. */
  user?: string;
  /** Egress proxy URL as seen from the sandbox, for package installs. */
  egressProxy?: string;
  /** Hosts reached directly, not through the proxy (the relay). */
  noProxy?: string;
  docker?: Docker;
  log?: (m: string) => void;
}

const WORKSPACE = "/workspace";
export const containerName = (sessionId: string) => `sf-sb-${sessionId}`;
export const volumeName = (sessionId: string) => `sf-ws-${sessionId}`;

/**
 * Production driver: one hardened container per session.
 * Non-root, read-only root filesystem, no capabilities, CPU/memory/PID limits, a
 * workspace volume that outlives the container, and no network except the sandbox network.
 */
export class DockerDriver implements SandboxDriver {
  readonly kind = "docker" as const;
  private readonly docker: Docker;
  private readonly log: (m: string) => void;

  constructor(private readonly o: DockerDriverOptions) {
    this.docker = o.docker ?? new Docker();
    this.log = o.log ?? (() => {});
  }

  /** The container settings, separate so tests can check them without Docker. */
  containerSpec(sessionId: string, opts: StartOptions): Docker.ContainerCreateOptions {
    const env = {
      SF_WORKSPACE: WORKSPACE,
      HOME: "/home/agent",
      CLAUDE_CONFIG_DIR: `${WORKSPACE}/${AGENT_STATE_DIR}`,
      ...(opts.browserProxy ? { SF_BROWSER_PROXY: opts.browserProxy, SF_BROWSER_PROXY_TOKEN: opts.relayToken } : {}),
      ANTHROPIC_BASE_URL: opts.relayUrl,
      ANTHROPIC_API_KEY: opts.relayToken,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      ...(this.o.egressProxy
        ? { HTTP_PROXY: this.o.egressProxy, HTTPS_PROXY: this.o.egressProxy, http_proxy: this.o.egressProxy, https_proxy: this.o.egressProxy }
        : {}),
      ...(this.o.noProxy ? { NO_PROXY: this.o.noProxy, no_proxy: this.o.noProxy } : {}),
      ...opts.env,
    };
    return {
      Image: this.o.image,
      name: containerName(sessionId),
      User: this.o.user,
      WorkingDir: WORKSPACE,
      Env: Object.entries(env).map(([k, v]) => `${k}=${v}`),
      OpenStdin: true,
      StdinOnce: false,
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
      Tty: false,
      Labels: { "sf.session": sessionId, "sf.role": "sandbox" },
      HostConfig: {
        Binds: [`${volumeName(sessionId)}:${WORKSPACE}`],
        ReadonlyRootfs: true,
        Tmpfs: { "/tmp": "rw,nosuid,size=512m", "/home/agent": "rw,nosuid,size=256m" },
        Memory: this.o.memoryBytes ?? 2 * 1024 ** 3,
        MemorySwap: this.o.memoryBytes ?? 2 * 1024 ** 3, // no swap beyond the memory limit
        NanoCpus: Math.round((this.o.cpus ?? 1) * 1e9),
        PidsLimit: this.o.pidsLimit ?? 256,
        CapDrop: ["ALL"],
        SecurityOpt: ["no-new-privileges"],
        NetworkMode: this.o.network,
        Runtime: this.o.runtime || undefined,
        AutoRemove: false,
        Privileged: false,
      },
    };
  }

  async start(sessionId: string, opts: StartOptions): Promise<Sandbox> {
    assertSafeId(sessionId);
    await this.docker.createVolume({ Name: volumeName(sessionId), Labels: { "sf.session": sessionId } }).catch(ignoreConflict);
    await this.removeContainer(sessionId); // a stale stopped container from an earlier run

    const container = await this.docker.createContainer(this.containerSpec(sessionId, opts));
    // Attach before starting so the runner's "ready" line can't be missed.
    const stream = await container.attach({ stream: true, stdin: true, stdout: true, stderr: true, hijack: true });
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    container.modem.demuxStream(stream, stdout, stderr);
    stream.on("end", () => {
      stdout.end();
      stderr.end();
    });
    stderr.on("data", (d: Buffer) => this.log(`[${sessionId}] ${d.toString().trimEnd()}`));
    await container.start();

    const conn = new RunnerConnection(stream as unknown as Writable, stdout, (line) => this.log(`[${sessionId}] bad line: ${line.slice(0, 200)}`));

    return {
      sessionId,
      conn,
      workspacePath: WORKSPACE,
      putFiles: async (localDir, dest) => {
        const target = path.posix.join(WORKSPACE, dest);
        if (!target.startsWith(`${WORKSPACE}/`) && target !== WORKSPACE) throw new Error(`outside workspace: ${dest}`);
        await this.exec(container, ["mkdir", "-p", target]);
        // Files land owned by the sandbox user, not root.
        const uid = 1000;
        await container.putArchive(tar.pack(localDir, { map: (h) => ({ ...h, uid, gid: uid }) }), { path: target });
      },
      getFiles: async (src, localDir) => {
        const target = path.posix.join(WORKSPACE, src);
        if (!target.startsWith(`${WORKSPACE}/`) && target !== WORKSPACE) throw new Error(`outside workspace: ${src}`);
        const archive = await container.getArchive({ path: `${target}/.` });
        await new Promise<void>((resolve, reject) => {
          const ex = tar.extract(localDir, {
            map: (h) => ({ ...h, name: h.name.replace(/^\.\/?/, "") }),
            // Never follow links out of the extraction folder.
            ignore: (_name, header) => header?.type === "symlink" || header?.type === "link",
          });
          archive.pipe(ex).on("finish", resolve).on("error", reject);
          archive.on("error", reject);
        });
      },
      getFile: async (rel, localPath) => {
        assertOutputPath(rel);
        const archive = await container.getArchive({ path: path.posix.join(WORKSPACE, rel) }).catch((err: { statusCode?: number }) => {
          throw err.statusCode === 404 ? new Error(`not a deliverable file: ${rel} (not found)`) : err;
        });
        // The archive holds exactly one entry; take it only if it's a regular file.
        await new Promise<void>((resolve, reject) => {
          const ex = tarStream.extract();
          let found = false;
          ex.on("entry", (header, stream, next) => {
            if (found || header.type !== "file") {
              stream.resume();
              stream.on("end", next);
              return;
            }
            found = true;
            stream.pipe(createWriteStream(localPath)).on("finish", next).on("error", reject);
          });
          ex.on("finish", () => (found ? resolve() : reject(new Error(`not a deliverable file: ${rel}`))));
          ex.on("error", reject);
          archive.on("error", reject);
          archive.pipe(ex);
        });
      },
      stop: async () => {
        conn.end();
        await container.stop({ t: 10 }).catch(ignoreNotRunning);
        await this.removeContainer(sessionId);
      },
    };
  }

  async destroy(sessionId: string) {
    assertSafeId(sessionId);
    await this.removeContainer(sessionId);
    await this.docker.getVolume(volumeName(sessionId)).remove({ force: true }).catch(ignoreNotFound);
  }

  /** Session ids of every sandbox container, running or not. */
  async listSandboxes(): Promise<string[]> {
    const cs = await this.docker.listContainers({ all: true, filters: { label: ["sf.role=sandbox"] } });
    return cs.map((c) => c.Labels["sf.session"]!).filter(Boolean);
  }

  /** After a restart no container is ours any more (their control streams died with the old process): remove them all, keep the volumes. */
  async removeStale(): Promise<string[]> {
    const ids = await this.listSandboxes();
    await Promise.all(ids.map((id) => this.removeContainer(id)));
    return ids;
  }

  private async removeContainer(sessionId: string) {
    await this.docker.getContainer(containerName(sessionId)).remove({ force: true }).catch(ignoreNotFound);
  }

  private async exec(container: Docker.Container, cmd: string[]) {
    const ex = await container.exec({ Cmd: cmd, AttachStdout: true, AttachStderr: true });
    const s = await ex.start({ hijack: true, stdin: false });
    await new Promise((r) => {
      s.on("end", r);
      s.resume();
    });
    const info = await ex.inspect();
    if (info.ExitCode !== 0) throw new Error(`${cmd.join(" ")} failed with ${info.ExitCode}`);
  }
}

const statusIs = (codes: number[]) => (err: { statusCode?: number }) => {
  if (!codes.includes(err.statusCode ?? 0)) throw err;
};
const ignoreNotFound = statusIs([404]);
const ignoreConflict = statusIs([409]);
const ignoreNotRunning = statusIs([304, 404]);
