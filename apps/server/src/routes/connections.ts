import type { FastifyInstance } from "fastify";
import type { ListConnectionsRes } from "@sf/shared";
import { BadStateError, safeReturnTo, type Connections } from "../connectors/connections";
import { NotFoundError } from "../sessions/errors";

type P = { Params: { id: string } };

/**
 * Connecting apps. `start` sends the browser to the app's sign-in; the app sends it back to `callback`,
 * which stores the (encrypted) tokens and returns the person to the web app.
 */
export function connectionRoutes(app: FastifyInstance, o: { connections: Connections; appUrl: string; onChange?: (userId: string, id: string) => void }) {
  const { connections } = o;
  const back = (path: string, params: Record<string, string>) => {
    const u = new URL(safeReturnTo(path), o.appUrl);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    return u.toString();
  };
  const known = (id: string) => {
    if (!connections.def(id)) throw new NotFoundError(`connector ${id}`);
  };

  app.get("/connections", async (req): Promise<ListConnectionsRes> => ({ items: connections.list(req.userId) }));

  app.get<P & { Querystring: { return_to?: string } }>("/connections/:id/start", async (req, reply) => {
    known(req.params.id);
    try {
      return reply.redirect(await connections.start(req.userId, req.params.id, req.query.return_to));
    } catch (err) {
      req.log.warn({ err }, "connector sign-in could not start");
      return reply.redirect(back(req.query.return_to ?? "/settings/connections", { connect_error: req.params.id }));
    }
  });

  app.get<P & { Querystring: Record<string, string | undefined> }>("/connections/:id/callback", async (req, reply) => {
    known(req.params.id);
    try {
      const { returnTo, userId } = await connections.callback(req.params.id, req.query);
      // The sign-in must finish in the same account that started it.
      if (userId !== req.userId) throw new BadStateError("signed in as someone else");
      o.onChange?.(userId, req.params.id);
      return reply.redirect(back(returnTo, { connected: req.params.id }));
    } catch (err) {
      if (err instanceof BadStateError) {
        return reply.code(400).type("text/plain").send(`This sign-in link isn't valid (${err.message}). Go back to the app and try connecting again.`);
      }
      req.log.warn({ err }, "connector sign-in failed");
      return reply.redirect(back("/settings/connections", { connect_error: req.params.id }));
    }
  });

  app.delete<P>("/connections/:id", async (req, reply) => {
    known(req.params.id);
    await connections.disconnect(req.userId, req.params.id);
    o.onChange?.(req.userId, req.params.id);
    return reply.code(204).send();
  });
}
