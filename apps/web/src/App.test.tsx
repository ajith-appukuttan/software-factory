import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "./App";

function renderApp() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>,
  );
}

describe("App", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows the server as connected when /health answers", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true, version: "0.0.0" }))));
    renderApp();
    expect(await screen.findByText("Server connected")).toBeInTheDocument();
  });

  it("shows the server as offline when /health fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 500 })));
    renderApp();
    expect(await screen.findByText("Server offline")).toBeInTheDocument();
  });
});
