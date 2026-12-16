import type { ConnectionInfo } from "@sf/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { api, connectUrl } from "../../lib/api";

/** The person's apps: connect, see who they're connected as and what that allows, disconnect. */
export function Connections() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["connections"], queryFn: api.listConnections });
  const [params] = useSearchParams();
  const items = q.data?.items ?? [];
  const nameOf = (id: string | null) => items.find((c) => c.id === id)?.name ?? id;
  const connected = params.get("connected");
  const failed = params.get("connect_error");

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl px-5 py-8 md:px-8">
        <h1 className="text-2xl font-[680] tracking-tight">Connected apps</h1>
        <p className="mt-1 max-w-[60ch] text-ink-soft">
          Connect the apps you use so the agent can work with your email, files and notes. It reads freely; anything that sends,
          posts or changes your data asks you first. Sign-ins are stored encrypted on the server and never reach the agent's workspace.
        </p>

        {connected && <p className="mt-5 rounded-md border border-rule bg-panel px-4 py-3 text-sm" role="status">{nameOf(connected)} is connected.</p>}
        {failed && <p className="mt-5 rounded-md border border-fail/40 bg-panel px-4 py-3 text-sm text-fail" role="alert">Couldn't connect {nameOf(failed)}. Try again; if it keeps failing, check the app's settings with whoever runs this server.</p>}

        {q.isError && <p className="mt-6 text-fail">Can't load your apps.</p>}
        {q.data && items.length === 0 && <p className="mt-6 text-muted">No apps are set up on this server yet.</p>}

        <ul className="mt-6 divide-y divide-rule border-y border-rule">
          {items.map((c) => (
            <AppRow key={c.id} c={c} onChange={() => void qc.invalidateQueries({ queryKey: ["connections"] })} />
          ))}
        </ul>
      </div>
    </div>
  );
}

function AppRow({ c, onChange }: { c: ConnectionInfo; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const disconnect = async () => {
    if (!confirm(`Disconnect ${c.name}? The agent won't be able to use it until you connect it again.`)) return;
    setBusy(true);
    try {
      await api.disconnect(c.id);
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't disconnect.");
    } finally {
      setBusy(false);
    }
  };
  const status =
    c.status === "connected" ? (c.account ? `Connected as ${c.account}` : "Connected")
    : c.status === "needs_reauth" ? "Needs reconnecting: the saved sign-in stopped working"
    : "Not connected";

  return (
    <li className="grid gap-x-6 gap-y-3 py-5 md:grid-cols-[1fr_auto]" data-testid={`app-${c.id}`}>
      <div className="min-w-0">
        <h2 className="text-base font-semibold">{c.name}</h2>
        <p className="mt-0.5 text-ink-soft">{c.description}</p>
        <p className={`mt-2 text-sm ${c.status === "needs_reauth" ? "font-medium text-ink" : "text-muted"}`} data-status={c.status}>
          {c.status === "connected" && <span aria-hidden className="mr-1.5 inline-block size-2 rounded-full bg-done align-middle" />}
          {c.status === "needs_reauth" && <span aria-hidden className="mr-1.5 inline-block size-2 rounded-full bg-attention align-middle" />}
          {status}
        </p>
        {c.scopes.length > 0 && (
          <details className="mt-2 text-sm">
            <summary className="cursor-pointer text-muted hover:text-ink">What connecting allows</summary>
            <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-ink-soft">
              {c.scopes.map((s) => <li key={s}>{s}</li>)}
            </ul>
          </details>
        )}
        {error && <p className="mt-1 text-sm text-fail" role="alert">{error}</p>}
      </div>
      <div className="flex items-start gap-2 md:justify-end">
        {c.status !== "connected" && (
          <a href={connectUrl(c.id, "/settings/connections")} className="rounded-md bg-ink px-4 py-2 text-sm font-medium text-panel">
            {c.status === "needs_reauth" ? "Reconnect" : "Connect"}
          </a>
        )}
        {c.status !== "not_connected" && (
          <button type="button" disabled={busy} onClick={() => void disconnect()} className="rounded-md border border-rule bg-panel px-4 py-2 text-sm hover:border-ink disabled:opacity-40">
            {busy ? "Disconnecting…" : "Disconnect"}
          </button>
        )}
      </div>
    </li>
  );
}
