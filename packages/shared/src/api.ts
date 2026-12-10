import { z } from "zod";

export const HealthRes = z.object({ ok: z.literal(true), version: z.string() });
export type HealthRes = z.infer<typeof HealthRes>;
