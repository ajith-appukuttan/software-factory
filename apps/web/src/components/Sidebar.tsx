import { useQuery } from "@tanstack/react-query";
import { NavLink } from "react-router";
import { api } from "../lib/api";
import { StatusMark, statusLabel } from "./StatusBadge";

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const sessions = useQuery({ queryKey: ["sessions"], queryFn: api.listSessions, refetchInterval: 4000 });
  return (
    <nav className="flex h-full flex-col" aria-label="Tasks">
      <div className="px-4 pb-3 pt-5">
        <p className="text-[0.9375rem] font-[680] tracking-tight">Software Factory</p>
      </div>
      <div className="px-3 pb-3">
        <NavLink to="/" onClick={onNavigate} className="flex items-center justify-center gap-2 rounded-md border border-ink px-3 py-2 text-sm font-medium hover:bg-ink hover:text-panel">
          New task
        </NavLink>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {sessions.isError && <p className="px-2 text-sm text-fail">Can't reach the server.</p>}
        {sessions.data?.items.length === 0 && <p className="px-2 text-sm text-muted">Your tasks will be listed here.</p>}
        <ul className="space-y-0.5">
          {sessions.data?.items.map((s) => (
            <li key={s.id}>
              <NavLink
                to={`/s/${s.id}`}
                onClick={onNavigate}
                className={({ isActive }) => `flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm ${isActive ? "bg-panel font-medium shadow-[inset_0_0_0_1px_var(--color-rule)]" : "text-ink-soft hover:bg-wash"}`}
              >
                <StatusMark status={s.status} />
                <span className="min-w-0 flex-1 truncate">{s.title ?? "Untitled task"}</span>
                <span className="sr-only">{statusLabel(s.status)}</span>
              </NavLink>
            </li>
          ))}
        </ul>
      </div>
      <div className="space-y-0.5 border-t border-rule px-3 py-3">
        <NavLink
          to="/schedules"
          onClick={onNavigate}
          className={({ isActive }) => `block rounded-md px-2.5 py-2 text-sm ${isActive ? "bg-panel font-medium shadow-[inset_0_0_0_1px_var(--color-rule)]" : "text-ink-soft hover:bg-wash"}`}
        >
          Scheduled tasks
        </NavLink>
        <NavLink
          to="/settings/connections"
          onClick={onNavigate}
          className={({ isActive }) => `block rounded-md px-2.5 py-2 text-sm ${isActive ? "bg-panel font-medium shadow-[inset_0_0_0_1px_var(--color-rule)]" : "text-ink-soft hover:bg-wash"}`}
        >
          Connected apps
        </NavLink>
      </div>
    </nav>
  );
}
