import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, connectUrl } from "../lib/api";

/**
 * The agent needs one of the person's apps. Connecting leaves the page for the app's sign-in and comes
 * back here; then "Continue" tells the agent to carry on. Hazard-striped until the app is connected.
 */
export function ConnectorCard(props: { sessionId: string; connector: string; name: string; reason: string; reconnect: boolean; latest: boolean; onContinue: () => Promise<void> }) {
  const connections = useQuery({ queryKey: ["connections"], queryFn: api.listConnections });
  const status = connections.data?.items.find((c) => c.id === props.connector)?.status;
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const verb = props.reconnect ? "Reconnect" : "Connect";

  if (status === "connected") {
    return (
      <div className="border-l-2 border-ink pl-4 text-sm" data-testid="connector-card">
        <p>
          <span className="font-semibold">{props.name}</span> <span className="text-ink-soft">is connected.</span>
        </p>
        {props.latest && !sent && (
          <button
            type="button"
            onClick={() => {
              setSent(true);
              props.onContinue().catch((err) => {
                setSent(false);
                setError(err instanceof Error ? err.message : "Couldn't send.");
              });
            }}
            className="mt-2 rounded-md bg-ink px-4 py-2 text-sm font-medium text-panel"
          >
            Continue
          </button>
        )}
        {error && <p className="mt-1 text-sm text-fail" role="alert">{error}</p>}
      </div>
    );
  }

  return (
    <div className="needs-you" role="group" aria-label={`The agent asks you to ${verb.toLowerCase()} ${props.name}`} data-testid="connector-card">
      <p className="text-base font-semibold leading-snug">
        {verb} {props.name}
      </p>
      <p className="mt-1 text-ink-soft">The agent needs it {/^(to|for|so)\b/i.test(props.reason) ? props.reason.replace(/\.$/, "") : `for this: ${props.reason.replace(/\.$/, "")}`}.</p>
      <p className="mt-2 text-sm text-muted">
        {props.reconnect ? "The saved sign-in stopped working. " : ""}You'll sign in with {props.name} and come back here. Reading is automatic; anything that changes your data asks you first.
      </p>
      <div className="mt-3 flex items-center gap-3">
        <a href={connectUrl(props.connector, `/s/${props.sessionId}`)} className="rounded-md bg-ink px-4 py-2 text-sm font-medium text-panel">
          {verb} {props.name}
        </a>
        <a href="/settings/connections" className="text-sm text-muted hover:text-ink">
          All apps
        </a>
      </div>
    </div>
  );
}
