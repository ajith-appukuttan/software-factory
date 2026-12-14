import { fileUrl } from "../lib/api";
import { badgeLabel, formatBytes, typeLabel } from "../lib/files";

/** A file the agent delivered, in the work log. */
export function FileCard(props: { sessionId: string; id: string; name: string; mime: string; size: number; note?: string; onOpen: () => void }) {
  return (
    <div className="flex items-center gap-4 rounded-lg border border-rule bg-panel px-4 py-3" data-testid="file-card">
      <span aria-hidden className="flex h-11 w-9 shrink-0 items-end justify-center rounded-sm border border-ink bg-paper pb-1 text-[0.625rem] font-semibold tracking-tight">
        {badgeLabel(props.mime, props.name)}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{props.name}</p>
        <p className="truncate text-sm text-muted">
          {typeLabel(props.mime, props.name)}, {formatBytes(props.size)}
          {props.note && <> · {props.note}</>}
        </p>
      </div>
      <div className="flex shrink-0 gap-2">
        <button type="button" onClick={props.onOpen} className="rounded-md bg-ink px-3 py-1.5 text-sm font-medium text-panel">
          Open
        </button>
        <a href={fileUrl(props.sessionId, props.id)} download={props.name} className="rounded-md border border-rule px-3 py-1.5 text-sm hover:border-ink">
          Download
        </a>
      </div>
    </div>
  );
}
