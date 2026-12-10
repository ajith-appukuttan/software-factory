import { HealthRes } from "@sf/shared";

const BASE = import.meta.env.VITE_API_URL ?? "/api";

export async function getHealth(): Promise<HealthRes> {
  const res = await fetch(`${BASE}/health`);
  if (!res.ok) throw new Error(`Health check failed: ${res.status}`);
  return HealthRes.parse(await res.json());
}
