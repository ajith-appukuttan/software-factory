import { useState } from "react";
import { BrowserRouter, Route, Routes } from "react-router";
import { Sidebar } from "./components/Sidebar";
import { Home } from "./pages/Home";
import { Session } from "./pages/Session";
import { Connections } from "./pages/settings/Connections";
import { Schedules } from "./pages/Schedules";

export default function App() {
  return (
    <BrowserRouter>
      <Shell />
    </BrowserRouter>
  );
}

function Shell() {
  const [drawer, setDrawer] = useState(false);
  return (
    <div className="flex h-full">
      <aside className="hidden w-64 shrink-0 border-r border-rule bg-paper md:block">
        <Sidebar />
      </aside>

      {drawer && (
        <div className="fixed inset-0 z-20 md:hidden" role="dialog" aria-modal="true" aria-label="Tasks">
          <button type="button" aria-label="Close" className="absolute inset-0 bg-ink/30" onClick={() => setDrawer(false)} />
          <div className="absolute inset-y-0 left-0 w-72 border-r border-rule bg-paper shadow-xl">
            <Sidebar onNavigate={() => setDrawer(false)} />
          </div>
        </div>
      )}

      <main className="flex min-w-0 flex-1 flex-col bg-panel">
        <div className="flex items-center gap-3 border-b border-rule bg-paper px-4 py-2 md:hidden">
          <button type="button" onClick={() => setDrawer(true)} aria-label="Show tasks" className="rounded-md border border-rule px-2.5 py-1 text-sm">
            Tasks
          </button>
          <span className="text-sm font-[680] tracking-tight">Software Factory</span>
        </div>
        <div className="min-h-0 flex-1">
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/s/:id" element={<Session />} />
            <Route path="/settings/connections" element={<Connections />} />
            <Route path="/schedules" element={<Schedules />} />
          </Routes>
        </div>
      </main>
    </div>
  );
}
