import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ConnectorCard } from "./ConnectorCard";
import { HandoffCard } from "./HandoffCard";
import type { BrowserFrame } from "@sf/shared";
import type { SessionStatus } from "@sf/shared";
import type { FileRef, Item } from "../state/view";
import { FileCard } from "./FileCard";
import { ApprovalCard } from "./ApprovalCard";
import { Markdown } from "./Markdown";
import { QuestionCard } from "./QuestionCard";
import { SubagentGroup } from "./SubagentGroup";
import { ToolLog } from "./ToolLog";

/**
 * The work log. Follows new activity while you're at the bottom; if you've scrolled up,
 * it leaves you there and offers a way back down.
 */
export function MessageList(props: {
  sessionId: string;
  items: Item[];
  files: FileRef[];
  onOpenFile: (fileId: string) => void;
  status: SessionStatus;
  onAnswer: (questionId: string, answers: Record<string, string>) => Promise<void>;
  onDecide: (approvalId: string, allow: boolean) => Promise<void>;
  /** After the person connected an app the agent asked for: tell the agent to carry on. */
  onContinue?: (appName: string) => Promise<void>;
  /** The browser's latest screen: shown on take-over and on browser approvals. */
  frame?: BrowserFrame;
}) {
  const { items, status } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [behind, setBehind] = useState(false);
  const live = status === "running" || status === "waiting";

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (atBottom.current) setBehind(false);
  };

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (atBottom.current) el.scrollTop = el.scrollHeight;
    else setBehind(true);
  }, [items]);

  // Start at the bottom when a session opens.
  useEffect(() => {
    atBottom.current = true;
  }, []);

  const lastTools = items.findLastIndex((i) => i.kind === "tools");
  // Only the newest app request, and only until the person has said something since, offers "Continue".
  const lastConnector = items.findLastIndex((i) => i.kind === "connector");
  const answeredConnector = items.findLastIndex((i) => i.kind === "user") > lastConnector;

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={scroller} onScroll={onScroll} className="h-full overflow-y-auto" data-testid="message-list">
        <ol className="mx-auto flex max-w-[46rem] flex-col gap-5 px-5 py-8 md:px-8">
          {items.map((item, idx) => (
            <li key={item.key}>
              <ItemView item={item} live={live && idx === lastTools} latest={idx === lastConnector && !answeredConnector && status !== "running"} onContinue={props.onContinue} frame={props.frame} onAnswer={props.onAnswer} onDecide={props.onDecide} sessionId={props.sessionId} files={props.files} onOpenFile={props.onOpenFile} />
            </li>
          ))}
        </ol>
      </div>
      {behind && (
        <button
          type="button"
          onClick={() => {
            const el = scroller.current;
            if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
          }}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-rule bg-panel px-3 py-1 text-sm shadow-sm hover:border-ink"
        >
          New activity below
        </button>
      )}
    </div>
  );
}

function ItemView(props: {
  item: Item;
  live: boolean;
  latest?: boolean;
  onContinue?: (appName: string) => Promise<void>;
  frame?: BrowserFrame;
  sessionId: string;
  files: FileRef[];
  onOpenFile: (fileId: string) => void;
  onAnswer: (id: string, a: Record<string, string>) => Promise<void>;
  onDecide: (id: string, allow: boolean) => Promise<void>;
}) {
  const { item, live, onAnswer, onDecide } = props;
  switch (item.kind) {
    case "user": {
      const attached = item.attachments.map((id) => props.files.find((f) => f.id === id)).filter((f): f is FileRef => !!f);
      return (
        <div className="ml-auto flex w-fit max-w-[85%] flex-col items-end gap-1.5">
          {attached.length > 0 && (
            <ul className="flex flex-wrap justify-end gap-1.5">
              {attached.map((f) => (
                <li key={f.id}>
                  <button type="button" onClick={() => props.onOpenFile(f.id)} className="rounded-md border border-rule bg-panel px-2.5 py-1 text-sm hover:border-ink" data-testid="attached-file">
                    {f.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="whitespace-pre-wrap rounded-lg bg-wash px-4 py-2.5 leading-relaxed" data-testid="user-message">
            {item.text}
          </div>
        </div>
      );
    }
    case "assistant":
      return (
        <div data-testid="assistant-message">
          <Markdown text={item.text} />
        </div>
      );
    case "tools":
      return <ToolLog calls={item.calls} live={live} />;
    case "subagents":
      return <SubagentGroup agents={item.agents} />;
    case "question":
      return <QuestionCard questions={item.questions} answers={item.answers} closed={item.closed} onAnswer={(a) => onAnswer(item.id, a)} />;
    case "approval":
      return (
        <ApprovalCard
          action={item.action} target={item.target} detail={item.detail} by={item.by} decision={item.decision} onDecide={(allow) => onDecide(item.id, allow)}
          // A browser step: show the page it's about to act on.
          image={!item.decision && props.frame && props.frame.url === item.detail ? props.frame.jpeg : undefined}
        />
      );
    case "handoff":
      return <HandoffCard sessionId={props.sessionId} reason={item.reason} ended={item.ended} frame={props.frame} />;
    case "file":
      return <FileCard sessionId={props.sessionId} id={item.id} name={item.name} mime={item.mime} size={item.size} note={item.note} onOpen={() => props.onOpenFile(item.id)} />;
    case "notice":
      return <p className={`text-sm ${item.tone === "error" ? "text-fail" : "text-muted"}`} role={item.tone === "error" ? "alert" : undefined}>{item.text}</p>;
    case "sources":
      return <SourcesRow sources={item.sources} />;
    case "connector":
      return (
        <ConnectorCard
          sessionId={props.sessionId} connector={item.connector} name={item.name} reason={item.reason} reconnect={item.reconnect}
          latest={!!props.latest && !!props.onContinue} onContinue={() => props.onContinue!(item.name)}
        />
      );
  }
}

/** The web pages behind an answer, so the person can check them. Links open in a new tab. */
function SourcesRow({ sources }: { sources: { url: string; title: string }[] }) {
  return (
    <section aria-label="Sources" className="flex flex-wrap items-baseline gap-x-2 gap-y-2">
      <h3 className="mr-1 text-xs font-semibold text-muted">Sources</h3>
      {sources.map((s) => {
        const host = new URL(s.url).hostname.replace(/^www\./, "");
        return (
          <a
            key={s.url}
            href={s.url}
            target="_blank"
            rel="noopener noreferrer nofollow"
            title={s.url}
            className="inline-flex max-w-[22rem] items-baseline gap-1.5 rounded-md border border-rule bg-panel px-2.5 py-1 text-sm hover:border-ink-soft focus-visible:outline-2"
          >
            <span className="shrink-0 font-medium text-ink">{host}</span>
            {s.title !== new URL(s.url).hostname && <span className="truncate text-ink-soft">{s.title}</span>}
          </a>
        );
      })}
    </section>
  );
}

export { formatBytes } from "../lib/files";
