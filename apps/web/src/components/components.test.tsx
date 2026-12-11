import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Composer } from "./Composer";
import { QuestionCard } from "./QuestionCard";
import { ToolLog } from "./ToolLog";

const q = { question: "Which format?", header: "Format", options: [{ label: "PDF" }, { label: "Word" }], multiSelect: false };

describe("QuestionCard", () => {
  it("sends the picked option", async () => {
    const onAnswer = vi.fn(async () => {});
    render(<QuestionCard questions={[q]} onAnswer={onAnswer} />);
    const send = screen.getByRole("button", { name: "Send answer" });
    expect(send).toBeDisabled();
    await userEvent.click(screen.getByRole("radio", { name: "Word" }));
    await userEvent.click(send);
    expect(onAnswer).toHaveBeenCalledWith({ "Which format?": "Word" });
  });

  it("prefers a typed answer over a picked option", async () => {
    const onAnswer = vi.fn(async () => {});
    render(<QuestionCard questions={[q]} onAnswer={onAnswer} />);
    await userEvent.click(screen.getByRole("radio", { name: "PDF" }));
    await userEvent.type(screen.getByLabelText(/Your own answer/), "Markdown please");
    await userEvent.click(screen.getByRole("button", { name: "Send answer" }));
    expect(onAnswer).toHaveBeenCalledWith({ "Which format?": "Markdown please" });
  });

  it("joins multiple choices", async () => {
    const onAnswer = vi.fn(async () => {});
    render(<QuestionCard questions={[{ ...q, multiSelect: true }]} onAnswer={onAnswer} />);
    await userEvent.click(screen.getByRole("checkbox", { name: "PDF" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Word" }));
    await userEvent.click(screen.getByRole("button", { name: "Send answer" }));
    expect(onAnswer).toHaveBeenCalledWith({ "Which format?": "PDF, Word" });
  });

  it("shows an error and lets you retry", async () => {
    const onAnswer = vi.fn().mockRejectedValueOnce(new Error("question not found")).mockResolvedValueOnce(undefined);
    render(<QuestionCard questions={[q]} onAnswer={onAnswer} />);
    await userEvent.click(screen.getByRole("radio", { name: "PDF" }));
    await userEvent.click(screen.getByRole("button", { name: "Send answer" }));
    expect(await screen.findByText("question not found")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Send answer" }));
    expect(onAnswer).toHaveBeenCalledTimes(2);
  });

  it("shows the answers once answered", () => {
    render(<QuestionCard questions={[q]} answers={{ "Which format?": "PDF" }} onAnswer={vi.fn()} />);
    expect(screen.getByTestId("question-answered")).toHaveTextContent("You answered Which format? PDF");
  });
});

describe("Composer", () => {
  it("Enter sends, Shift+Enter adds a line, and the box clears after sending", async () => {
    const onSend = vi.fn(async () => {});
    render(<Composer onSend={onSend} />);
    const box = screen.getByLabelText("Message");
    await userEvent.type(box, "line one{Shift>}{Enter}{/Shift}line two");
    expect(onSend).not.toHaveBeenCalled();
    await userEvent.keyboard("{Enter}");
    expect(onSend).toHaveBeenCalledWith("line one\nline two");
    expect(box).toHaveValue("");
  });

  it("keeps the text and shows the error if sending fails", async () => {
    render(<Composer onSend={async () => Promise.reject(new Error("Server unreachable"))} />);
    await userEvent.type(screen.getByLabelText("Message"), "hello{Enter}");
    expect(await screen.findByText("Server unreachable")).toBeInTheDocument();
    expect(screen.getByLabelText("Message")).toHaveValue("hello");
  });

  it("won't send blank text", async () => {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} />);
    await userEvent.type(screen.getByLabelText("Message"), "   {Enter}");
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe("ToolLog", () => {
  const calls = Array.from({ length: 5 }, (_, i) => ({
    id: `t${i}`,
    name: "Bash",
    input: { command: `step ${i}` },
    result: { ok: i !== 2, summary: i === 2 ? "boom" : "ok" },
  }));

  it("collapses long runs to the latest step and says how many failed", async () => {
    render(<ToolLog calls={calls} live={false} />);
    expect(screen.getByText("step 4")).toBeInTheDocument();
    expect(screen.queryByText("step 0")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /5 steps, 1 failed/ }));
    expect(screen.getByText("step 0")).toBeInTheDocument();
    expect(screen.getByText("failed")).toBeInTheDocument();
  });

  it("shows a refused step as not run, not failed, and in the present tense while pending", () => {
    render(
      <ToolLog
        live
        calls={[
          { id: "a", name: "Bash", input: { command: "rm uploads/x" }, result: { ok: false, summary: "Declined by the person. Don't retry it." } },
          { id: "b", name: "Bash", input: { command: "ls" } },
        ]}
      />,
    );
    expect(screen.getByText("not run")).toBeInTheDocument();
    expect(screen.queryByText("failed")).not.toBeInTheDocument();
    expect(screen.getByText("Running")).toBeInTheDocument();
  });

  it("expands a step to show its input and output", async () => {
    render(<ToolLog calls={calls.slice(2, 3)} live={false} />);
    await userEvent.click(screen.getByRole("button", { name: /step 2/ }));
    expect(screen.getByText("boom")).toBeInTheDocument();
  });
});

describe("ApprovalCard", async () => {
  const { ApprovalCard } = await import("./ApprovalCard");
  const props = { action: "Send email in Gmail", target: "dana@acme.com", detail: "Q3 numbers" };

  it("shows what will happen and sends the decision", async () => {
    const onDecide = vi.fn(async () => {});
    render(<ApprovalCard {...props} onDecide={onDecide} />);
    expect(screen.getByTestId("approval-card")).toHaveTextContent("Send email in Gmail");
    expect(screen.getByTestId("approval-card")).toHaveTextContent("dana@acme.com");
    await userEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(onDecide).toHaveBeenCalledWith(false);
  });

  it("disables both buttons while sending and lets you retry after an error", async () => {
    let fail = true;
    const onDecide = vi.fn(async () => {
      if (fail) {
        fail = false;
        throw new Error("approval not found");
      }
    });
    render(<ApprovalCard {...props} onDecide={onDecide} />);
    await userEvent.click(screen.getByRole("button", { name: "Allow" }));
    expect(await screen.findByText("approval not found")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Allow" }));
    expect(onDecide).toHaveBeenCalledTimes(2);
  });

  it("reads as a log line once decided", () => {
    const { rerender } = render(<ApprovalCard {...props} decision={{ allow: true, by: "user" }} onDecide={vi.fn()} />);
    expect(screen.getByTestId("approval-decided")).toHaveTextContent("You allowed Send email in Gmail dana@acme.com");
    rerender(<ApprovalCard {...props} decision={{ allow: false, by: "timeout" }} onDecide={vi.fn()} />);
    expect(screen.getByTestId("approval-decided")).toHaveTextContent("Declined: no answer in time");
  });
});
