# Stage 08: Files: uploads, delivery, preview

> **Phase:** MVP · **Estimate:** 1 week · **Depends on:** 03, 05 · **Unblocks:** 10

## Goal

Users attach files to a message; the agent delivers finished files back as cards that preview in the browser and download.

## Why

The product's promise is finished work, which is usually a file: a spreadsheet, a report, a deck, a chart. Getting files in and out smoothly matters as much as the agent itself.

## Design

```
Upload:   browser ──multipart──► POST /uploads ──► DATA_DIR/files/<sid>/<fid>  (kept)
                                                └► copy into sandbox /workspace/uploads/<name>

Delivery: agent ── send_file({path}) ──► runner checks path under /workspace/outputs
                                         └► emits file_ready {path}
          server ── copies out of the volume ──► DATA_DIR/files/<sid>/<fid>
                 ── saves files row ──► publishes `file` event ──► FileCard

Preview:  GET /files/:fid/preview ──► image / pdf / html / md / csv as-is
                                  ──► docx/xlsx/pptx → PDF via LibreOffice (cached)
```

Files always live on the host (or S3 later) as well as in the sandbox, so they survive the sandbox being removed.

## Steps

### 1. Upload route

`POST /sessions/:id/uploads` with `@fastify/multipart`:

1. Limits: 100 MB per file, 10 files per request, 1 GB per session total.
2. Sanitise the name: keep letters, digits, spaces, `.`, `_`, `-`; collapse others to `_`; if it already exists, add ` (2)`.
3. Stream to `DATA_DIR/files/<sid>/<fid>` while hashing (sha256).
4. Detect the real type with `file-type` (don't trust the extension or browser MIME).
5. Copy into the sandbox volume at `/workspace/uploads/<name>`. Do this with `container.putArchive()` (tar stream) if the container is running, or through a short-lived helper container that mounts the volume if not.
6. Save a `files` row with `kind: "upload"`. Return `{ id, name, size, mime }`.

The composer uploads files as soon as they're picked (progress bar per file), then sends the message with `attachments: [fileId…]`. The server adds a line to the prompt:

```
[Attached: uploads/sales.csv (CSV, 2.1 MB), uploads/brief.docx (Word, 48 KB)]
```

### 2. `send_file` tool (runner)

```ts
tool("send_file", "Deliver a finished file to the user. Only files in /workspace/outputs can be sent.",
  { path: z.string(), note: z.string().max(200).optional() },
  async ({ path: p, note }) => {
    const real = await fs.realpath(path.resolve("/workspace", p));
    if (!real.startsWith("/workspace/outputs/")) return text("Only files in /workspace/outputs can be sent.", true);
    const st = await fs.stat(real);
    if (st.size > 400 * 1024 ** 2) return text("File too large (max 400 MB).", true);
    emit({ type: "file_ready", path: real, note });            // internal; server turns it into `file`
    return text(`Sent ${path.basename(real)} to the user.`);
  });
```

`realpath` stops symlink tricks (`outputs/x → /etc/passwd`).

### 3. Server side of delivery

On `file_ready`: `container.getArchive({ path })` → untar → write to `DATA_DIR/files/<sid>/<fid>` → detect type → `files` row (`kind: "output"`) → publish `{ type: "file", id, name, mime, size }`. If the same path is sent again, create a new version (`report.docx`, then `report (v2).docx` in the UI) instead of overwriting.

### 4. Download and preview routes

| Route | Behaviour |
|---|---|
| `GET /files/:fid` | `Content-Disposition: attachment`, correct MIME, owner check |
| `GET /files/:fid/preview` | See table below |

| Type | Preview |
|---|---|
| png, jpg, gif, webp, svg | Served as-is (SVG with `Content-Security-Policy: sandbox`) |
| pdf | Served as-is; rendered with `react-pdf` |
| html | Served from a **separate origin** (e.g. `files.yourapp.com`) into `<iframe sandbox="allow-scripts">` |
| md, txt, csv, json | Served as text; rendered client-side (CSV → table, first 1,000 rows) |
| docx, xlsx, pptx | Converted to PDF with LibreOffice in a throwaway sandbox container (`soffice --headless --convert-to pdf`), cached as `<fid>.pdf` |
| mp4, mp3 | `<video>`/`<audio>` with range requests |
| other | No preview; download only |

Conversion is slow (2–10 s), so run it in a background job when the file is created, and show "Preparing preview…" until it's ready.

### 5. UI

- `FileCard` (in the conversation): icon by type, name, size, note, **Open** (preview drawer) and **Download**.
- `FilesPanel` (right column, under tasks): every output file, newest first; uploads in a separate "Your files" group.
- `FilePreview` drawer: full-height side panel with the viewer and a download button; arrow keys move between files.
- Drag and drop onto the conversation to attach; paste images from the clipboard.

### 6. System prompt additions

```
Files:
- The user's files are in /workspace/uploads. Don't change them; write new versions to /workspace/outputs.
- When a deliverable is finished, call send_file with its path. Name files clearly
  (e.g. "Q3 revenue model.xlsx"), using letters, digits, spaces, . _ - only.
- After sending, describe the file in one line; don't repeat its contents.
```

## Files

- `apps/server/src/routes/{uploads,files}.ts`
- `apps/server/src/files/{store,convert,detect}.ts`
- `sandbox/runner/src/tools/sendFile.ts`
- `apps/web/src/components/{FileCard,FilesPanel,FilePreview,AttachButton}.tsx`

## Tests

| Test | Expect |
|---|---|
| Upload 101 MB | 413 with a clear message |
| Upload `../../etc/passwd` as a name | Saved as `.._.._etc_passwd` inside uploads |
| `send_file("../uploads/x")` | Refused |
| `send_file` of a symlink to `/etc/passwd` | Refused |
| docx preview | PDF returned; cached on second call |
| HTML preview | Served from the files origin with sandbox CSP |
| Other user's `GET /files/:fid` | 404 |

E2E: upload CSV → "make an Excel model with a chart" → `.xlsx` card → preview shows the chart → download opens in Excel.

## Done when

- [ ] The CSV → xlsx flow above works end to end.
- [ ] Previews work for every type in the table.
- [ ] Files survive the sandbox being stopped and removed.

## Risks

- **LibreOffice rendering differs from Office:** good enough for preview; note "Preview may differ slightly from Microsoft Office."
- **Storage growth:** keep sizes on the session; add per-user quotas in Stage 16.
- **Malicious uploads:** never execute or render them on the API origin; only inside the sandbox or the separate files origin.

## As built

- **`send_file` is a real SDK tool.** The runner serves it in-process with `createSdkMcpServer` as
  `mcp__sf__send_file` (checked first with an experiment: it's offered next to the built-ins and goes through
  `canUseTool`). It resolves symlinks and only accepts regular files under `outputs/`, up to 400 MB, then sends
  `{ t: "file_ready", path, note }` to the host.
- **The host doesn't trust the runner.** `Sandbox.getFile` re-checks the path (`outputs/…`, no `..`) and copies only
  a regular file: a real-path check in the process driver, and in the Docker driver only a tar entry of type `file`
  (links are refused; Docker's 404 becomes "not a deliverable file").
- **Store:** `apps/server/src/files/store.ts`, with bytes on disk under `DATA_DIR/files/<session>/<file>` (they outlive the
  sandbox), and records in memory until Stage 09. Names are made safe (`sanitizeName`) and unique
  (`report (2).csv`); types come from magic bytes first (`file-type`), then the extension for text formats.
- **Uploads:** one request per file from the UI (each with its own progress and error); 100 MB per file, 1 GB per task.
  The server copies uploads into the sandbox's `uploads/` (starting it if needed) and announces each as a
  `file` event with `kind: "upload"`. Attachments on a message are named for the agent:
  `[Attached: uploads/notes.md (Markdown, 7 B)]`.
- **Serving files safely:** every file is sent with `nosniff` and `Content-Security-Policy: sandbox`; downloads are
  `application/octet-stream`; `?inline=1` only for images, PDF, audio, video and text, and text is always served as
  `text/plain`. HTML is never shown inline. That made a separate files origin unnecessary for now.
- **Office previews:** `PdfConverter` runs LibreOffice headless, one at a time, with a throwaway profile and a 90-second
  limit, and caches the PDF next to the file. It runs **on the API host**, which parses untrusted files there;
  before production, move conversion into a sandbox container (the sandbox image already has LibreOffice).
- **UI:** "Attach files", drag and drop, and paste in the message box (on the home page, attaching creates the task
  first); chips with progress; uploads show on their message, deliveries as a card (Open / Download) in the log;
  the panel lists "From the agent" and "Your files"; a preview drawer shows images, PDFs, Office (via PDF), CSV as
  a table, Markdown rendered, text, audio and video.
- **Fixes found on the way:** server shutdown hung on unread responses (now `forceCloseConnections`); log rows had no
  real space between words (screen readers and copy-paste read "Readuploads/…").
- **Tests:** type detection and names; upload, attach, download headers, refusals; delivery through the real runner
  and SDK, including a refused `uploads/` path and a Word → PDF preview; Docker copy-out with a symlink refused;
  browser test: attach on the home page, delivered file card, preview, download.

## Next

[Stage 09: Persistence](./09-persistence.md)
