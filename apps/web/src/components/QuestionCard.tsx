import { useState } from "react";
import type { Question } from "@sf/shared";

/**
 * The agent's question. Hazard-striped because the run is paused until it's answered.
 * Each question takes one option (or several when multiSelect), or a typed answer.
 */
export function QuestionCard(props: {
  questions: Question[];
  answers?: Record<string, string>;
  /** Why it can no longer be answered, if it can't. */
  closed?: string;
  onAnswer: (answers: Record<string, string>) => Promise<void>;
}) {
  const { questions, answers } = props;
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (props.closed && !answers) {
    return (
      <div className="space-y-0.5 border-l-2 border-rule pl-4 text-sm" data-testid="question-closed">
        {questions.map((q) => (
          <p key={q.question} className="text-ink-soft">{q.question}</p>
        ))}
        <p className="text-muted">Not answered. {props.closed}</p>
      </div>
    );
  }

  if (answers) {
    return (
      <div className="space-y-0.5 border-l-2 border-ink pl-4 text-sm" data-testid="question-answered">
        {questions.map((q) => (
          <p key={q.question}>
            <span className="text-muted">You answered</span> <span className="text-ink-soft">{q.question}</span>{" "}
            <span className="font-semibold">{answers[q.question] ?? "(no answer)"}</span>
          </p>
        ))}
      </div>
    );
  }

  const answerFor = (q: Question) => other[q.question]?.trim() || (picked[q.question] ?? []).join(", ");
  const complete = questions.every((q) => answerFor(q));

  const toggle = (q: Question, label: string) =>
    setPicked((p) => {
      const cur = p[q.question] ?? [];
      const next = q.multiSelect ? (cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label]) : [label];
      return { ...p, [q.question]: next };
    });

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!complete || sending) return;
    setSending(true);
    setError(null);
    try {
      await props.onAnswer(Object.fromEntries(questions.map((q) => [q.question, answerFor(q)])));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send the answer.");
      setSending(false);
    }
  };

  return (
    <form className="needs-you" onSubmit={submit} data-testid="question-card" aria-label="The agent is waiting for your answer">
      <div className="space-y-5">
        {questions.map((q) => (
          <fieldset key={q.question}>
            <legend className="mb-2 text-base font-semibold leading-snug">{q.question}</legend>
            <div className="flex flex-wrap gap-2">
              {q.options.map((o) => {
                const on = (picked[q.question] ?? []).includes(o.label) && !other[q.question]?.trim();
                return (
                  <button
                    key={o.label}
                    type="button"
                    role={q.multiSelect ? "checkbox" : "radio"}
                    aria-checked={on}
                    onClick={() => toggle(q, o.label)}
                    title={o.description || undefined}
                    className={`rounded-md border px-3 py-1.5 text-sm transition-colors ${on ? "border-ink bg-ink text-panel" : "border-rule bg-panel hover:border-ink"}`}
                  >
                    {o.label}
                  </button>
                );
              })}
            </div>
            <input
              type="text"
              value={other[q.question] ?? ""}
              onChange={(e) => setOther((s) => ({ ...s, [q.question]: e.target.value }))}
              placeholder="Or type your own answer"
              aria-label={`Your own answer to: ${q.question}`}
              className="mt-2 w-full max-w-md rounded-md border border-rule bg-paper/50 px-3 py-1.5 text-sm placeholder:text-muted focus:border-ink focus:outline-none"
            />
          </fieldset>
        ))}
      </div>
      <div className="mt-4 flex items-center gap-3">
        <button type="submit" disabled={!complete || sending} className="rounded-md bg-ink px-4 py-2 text-sm font-medium text-panel disabled:opacity-40">
          {sending ? "Sending…" : "Send answer"}
        </button>
        {error && <span className="text-sm text-fail">{error}</span>}
      </div>
    </form>
  );
}
