import { mkdir } from "node:fs/promises";
import path from "node:path";

export const WORKSPACE_DIRS = ["uploads", "outputs", "scratch"] as const;

/** Creates the standard workspace layout under root and returns its absolute path. */
export async function ensureWorkspace(root: string): Promise<string> {
  const abs = path.resolve(root);
  await Promise.all(WORKSPACE_DIRS.map((d) => mkdir(path.join(abs, d), { recursive: true })));
  return abs;
}

/** True when target is root itself or inside it (no ../ escapes). */
export function isInside(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(root, target));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}
