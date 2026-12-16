import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Encrypts secrets at rest (OAuth tokens, PKCE verifiers, registered client secrets) with AES-256-GCM.
 * Stored as `v1:<key id>:<base64 of iv | tag | ciphertext>`. Old keys stay readable for rotation: encrypt
 * always uses the current key; decrypt picks the key by id. `context` (e.g. "user:connector") is bound as
 * associated data, so a ciphertext copied to another row doesn't decrypt.
 */
export class TokenCipher {
  constructor(private readonly keys: Map<string, Buffer>, private readonly currentId: string) {
    if (!keys.has(currentId)) throw new Error(`no key with id ${currentId}`);
    for (const [id, k] of keys) {
      if (k.length !== 32) throw new Error(`key ${id} must be 32 bytes (base64 of 32 random bytes)`);
      if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`key id ${id} may use letters, digits, - and _ only`);
    }
  }

  encrypt(plaintext: string, context: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.keys.get(this.currentId)!, iv);
    c.setAAD(Buffer.from(context));
    const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
    return `v1:${this.currentId}:${Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64")}`;
  }

  decrypt(stored: string, context: string): string {
    const [v, id, b64] = stored.split(":");
    if (v !== "v1" || !id || !b64) throw new Error("not an encrypted value");
    const key = this.keys.get(id);
    if (!key) throw new Error(`encrypted with key ${id}, which isn't configured`);
    const raw = Buffer.from(b64, "base64");
    const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    d.setAAD(Buffer.from(context));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
  }

  /** True if this value was encrypted with an older key (re-encrypt it to finish a rotation). */
  isStale(stored: string) {
    return stored.split(":")[1] !== this.currentId;
  }

  /**
   * From TOKEN_ENC_KEY (base64, 32 bytes; id from TOKEN_ENC_KEY_ID, default "k1") plus TOKEN_ENC_OLD_KEYS
   * ("id:base64,id:base64") for rotation. Without TOKEN_ENC_KEY, a key is generated once in
   * DATA_DIR/token.key (fine for one machine; set TOKEN_ENC_KEY in production).
   */
  static fromEnv(env: NodeJS.ProcessEnv, dataDir: string, log: (m: string) => void = () => {}): TokenCipher {
    const keys = new Map<string, Buffer>();
    for (const pair of (env.TOKEN_ENC_OLD_KEYS ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
      const [id, b64] = pair.split(":");
      if (!id || !b64) throw new Error("TOKEN_ENC_OLD_KEYS must look like id:base64,id:base64");
      keys.set(id, Buffer.from(b64, "base64"));
    }
    const currentId = env.TOKEN_ENC_KEY_ID || "k1";
    if (env.TOKEN_ENC_KEY) {
      keys.set(currentId, Buffer.from(env.TOKEN_ENC_KEY, "base64"));
    } else {
      const file = path.join(dataDir, "token.key");
      if (!existsSync(file)) {
        mkdirSync(dataDir, { recursive: true });
        writeFileSync(file, randomBytes(32).toString("base64"), { mode: 0o600 });
        log(`TOKEN_ENC_KEY not set: generated ${file}. Set TOKEN_ENC_KEY in production.`);
      }
      chmodSync(file, 0o600);
      keys.set(currentId, Buffer.from(readFileSync(file, "utf8").trim(), "base64"));
    }
    return new TokenCipher(keys, currentId);
  }
}
