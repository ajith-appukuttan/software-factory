import { useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { useNavigate } from "react-router";
import { Composer } from "../components/Composer";
import { api, uploadFiles } from "../lib/api";

const EXAMPLES = [
  "Turn my meeting notes into a one-page update for leadership",
  "Build a 12-month revenue model in Excel from these assumptions",
  "Clean up this contacts CSV and remove duplicates",
  "Summarise these three articles into a briefing",
];

/** Start a new task: create a session named after the request, send it, open it. */
export function Home() {
  const navigate = useNavigate();
  const qc = useQueryClient();

  // Attaching a file before the first message needs somewhere to put it: create the task then.
  const draft = useRef<Promise<string> | null>(null);
  const sessionForDraft = () => (draft.current ??= api.createSession().then((s) => s.id));

  const start = async (text: string, attachments: string[] = []) => {
    const title = text.length > 60 ? `${text.slice(0, 57).trimEnd()}…` : text;
    let id: string;
    if (draft.current) {
      id = await draft.current;
      await api.renameSession(id, title);
    } else {
      id = (await api.createSession(title)).id;
    }
    const s = { id };
    await api.send(s.id, { text, attachments });
    await qc.invalidateQueries({ queryKey: ["sessions"] });
    navigate(`/s/${s.id}`);
  };

  return (
    <div className="flex h-full flex-col items-center justify-center px-5 pb-16">
      <div className="w-full max-w-[42rem]">
        <h1 className="mb-6 text-2xl font-[640] leading-tight tracking-tight">What should we work on?</h1>
        <Composer
          onSend={start}
          onUpload={async (files, onProgress) => uploadFiles(await sessionForDraft(), files, onProgress)}
          size="large"
          autoFocus
          placeholder="Describe the job and what you want back"
        />
        <div className="mt-6">
          <p className="mb-2 text-sm text-muted">Or start from one of these</p>
          <ul className="flex flex-col gap-1">
            {EXAMPLES.map((e) => (
              <li key={e}>
                <button type="button" onClick={() => void start(e)} className="text-left text-sm text-ink-soft underline decoration-rule underline-offset-4 hover:text-ink hover:decoration-ink">
                  {e}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
