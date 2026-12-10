import { useQuery } from "@tanstack/react-query";
import { getHealth } from "./lib/api";

/**
 * Stage 00 shell: the three-panel layout from docs/stages/05-react-chat-ui.md,
 * with placeholders until the chat (Stage 05) and tasks (Stage 07) are built.
 */
export default function App() {
  const health = useQuery({ queryKey: ["health"], queryFn: getHealth, retry: false });

  return (
    <div className="grid h-screen grid-cols-1 md:grid-cols-[240px_1fr_280px]">
      <aside className="hidden border-r border-neutral-200 p-4 md:block dark:border-neutral-800">
        <h2 className="text-sm font-semibold text-neutral-500">Sessions</h2>
      </aside>

      <main className="flex flex-col">
        <header className="flex items-center justify-between border-b border-neutral-200 px-6 py-3 dark:border-neutral-800">
          <h1 className="text-lg font-semibold">Software Factory</h1>
          <ServerStatus state={health.isPending ? "checking" : health.isSuccess ? "up" : "down"} />
        </header>
        <section className="flex flex-1 items-center justify-center p-6 text-neutral-500">
          Describe a task to get started. (Chat arrives in Stage 05.)
        </section>
      </main>

      <aside className="hidden border-l border-neutral-200 p-4 md:block dark:border-neutral-800">
        <h2 className="text-sm font-semibold text-neutral-500">Tasks</h2>
      </aside>
    </div>
  );
}

function ServerStatus({ state }: { state: "checking" | "up" | "down" }) {
  const label = { checking: "Checking server…", up: "Server connected", down: "Server offline" }[state];
  const dot = { checking: "bg-neutral-400", up: "bg-green-500", down: "bg-red-500" }[state];
  return (
    <span role="status" className="flex items-center gap-2 text-sm text-neutral-600 dark:text-neutral-400">
      <span className={`h-2 w-2 rounded-full ${dot}`} />
      {label}
    </span>
  );
}
