import type { BrowserFrame } from "@sf/shared";

/** The sandbox browser as the agent last saw it: address and screen. Read-only. */
export function BrowserPane({ frame }: { frame: BrowserFrame }) {
  let host = frame.url;
  let rest = "";
  try {
    const u = new URL(frame.url);
    host = u.host;
    rest = `${u.pathname === "/" ? "" : u.pathname}${u.search}`;
  } catch {
    /* not a URL (about:blank) */
  }
  return (
    <section aria-label="Browser" data-testid="browser-pane">
      <h2 className="mb-2 text-sm font-semibold">Browser</h2>
      <div className="overflow-hidden rounded-md border border-rule bg-panel">
        <p className="truncate border-b border-rule bg-wash px-2.5 py-1.5 text-xs" title={frame.url}>
          <span className="font-medium text-ink">{host}</span>
          <span className="text-muted">{rest}</span>
        </p>
        <img src={`data:image/jpeg;base64,${frame.jpeg}`} alt={`The browser showing ${frame.title || host}`} className="block aspect-[16/10] w-full object-cover object-top" />
      </div>
      {frame.title && <p className="mt-1 truncate text-xs text-muted">{frame.title}</p>}
    </section>
  );
}
