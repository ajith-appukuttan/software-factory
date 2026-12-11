import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SessionStatus } from "@sf/shared";
import type { Item } from "../state/view";
import { ApprovalCard } from "./ApprovalCard";
import { Markdown } from "./Markdown";
import { QuestionCard } from "./QuestionCard";
import { ToolLog } from "./ToolLog";

/**
 * The work log. Follows new activity while you're at the bottom; if you've scrolled up,
 * it leaves you there and offers a way back down.
 */
export function MessageList(props: {
  items: Item[];
  status: SessionStatus;
  onAnswer: (questionId: string, answers: Record<string, string>) => Promise<void>;
  onDecide: (approvalId: string, allow: boolean) => Promise<void>;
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

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={scroller} onScroll={onScroll} className="h-full overflow-y-auto" data-testid="message-list">
        <ol className="mx-auto flex max-w-[46rem] flex-col gap-5 px-5 py-8 md:px-8">
          {items.map((item, idx) => (
            <li key={item.key}>
              <ItemView item={item} live={live && idx === lastTools} onAnswer={props.onAnswer} onDecide={props.onDecide} />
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
  onAnswer: (id: string, a: Record<string, string>) => Promise<void>;
  onDecide: (id: string, allow: boolean) => Promise<void>;
}) {
  const { item, live, onAnswer, onDecide } = props;
  switch (item.kind) {
    case "user":
      return (
        <div className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-lg bg-wash px-4 py-2.5 leading-relaxed" data-testid="user-message">
          {item.text}
        </div>
      );
    case "assistant":
      return (
        <div data-testid="assistant-message">
          <Markdown text={item.text} />
        </div>
      );
    case "tools":
      return <ToolLog calls={item.calls} live={live} />;
    case "question":
      return <QuestionCard questions={item.questions} answers={item.answers} onAnswer={(a) => onAnswer(item.id, a)} />;
    case "approval":
      return <ApprovalCard action={item.action} target={item.target} detail={item.detail} decision={item.decision} onDecide={(allow) => onDecide(item.id, allow)} />;
    case "file":
      return (
        <div className="flex items-center gap-3 rounded-md border border-rule bg-panel px-4 py-3 text-sm">
          <span className="font-medium">{item.name}</span>
          <span className="text-muted">{formatBytes(item.size)}</span>
        </div>
      );
    case "notice":
      return <p className={`text-sm ${item.tone === "error" ? "text-fail" : "text-muted"}`} role={item.tone === "error" ? "alert" : undefined}>{item.text}</p>;
  }
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 ** 2).toFixed(1)} MB`;
}
