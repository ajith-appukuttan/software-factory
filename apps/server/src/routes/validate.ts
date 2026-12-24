import type { FastifyReply, FastifyRequest } from "fastify";
import { z, ZodError } from "zod";
import { ConflictError, NotFoundError } from "../sessions/errors";
import { ScheduleError } from "../scheduler/service";

/** Parses with a Zod schema; failures become 400 responses via the error handler. */
export const parse = <T extends z.ZodType>(schema: T, value: unknown): z.infer<T> => schema.parse(value ?? {});

export function errorHandler(err: Error & { statusCode?: number; code?: string }, req: FastifyRequest, reply: FastifyReply) {
  if (err instanceof ZodError) {
    const issue = err.issues[0];
    return reply.code(400).send({ error: { code: "invalid_request", message: issue ? `${issue.path.join(".") || "body"}: ${issue.message}` : "Invalid request" } });
  }
  if (err instanceof ScheduleError) return reply.code(400).send({ error: { code: "invalid_schedule", message: err.message } });
  if (err instanceof NotFoundError) return reply.code(404).send({ error: { code: "not_found", message: err.message } });
  if (err instanceof ConflictError) return reply.code(409).send({ error: { code: "conflict", message: err.message } });
  if (err.code === "FST_REQ_FILE_TOO_LARGE" || err.code === "FST_FILES_LIMIT") return reply.code(413).send({ error: { code: "too_large", message: err.message } });
  if (err.code === "FST_INVALID_MULTIPART_CONTENT_TYPE") return reply.code(400).send({ error: { code: "invalid_request", message: "Send files as multipart/form-data." } });
  if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: { code: err.code ?? "bad_request", message: err.message } });
  req.log.error(err);
  return reply.code(500).send({ error: { code: "internal", message: "Something went wrong" } });
}
