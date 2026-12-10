# Stage 17 (optional): Local folder access

> **Phase:** Later · **Estimate:** 2 weeks · **Depends on:** 16 · **Unblocks:** tasks on files that live on the user's computer

## Goal

Let a user connect a folder on their own computer so the agent can read files from it and write results back, without uploading everything by hand.

## Why

A web app can't reach the user's disk. Uploads work for a few files, but "tidy up my Downloads folder" or "update every spreadsheet in this project folder" need real folder access. This is the one capability the React choice gave up compared with Electron.

## Options

| | A: Companion CLI (recommended) | B: File System Access API |
|---|---|---|
| How | User runs `npx software-factory-link` | Browser asks the user to pick a folder |
| Browsers | All | Chrome and Edge only |
| Works with the tab closed | Yes | No |
| Large folders | Fine (streams, watches) | Slow (everything through the tab) |
| Install | One command | None |
| Security | Scoped to chosen folders; signed binary | Browser-enforced scope |

Start with **A**. Add B later as a zero-install option for quick, small jobs.

## Design (Option A)

```
User's computer                                Cloud
┌───────────────────────────┐   WSS (outbound)  ┌─────────────────────────┐
│ sf-link (Node CLI)         │◄────────────────►│ API: /link endpoint      │
│  - device token (paired)   │                  │  link registry per user  │
│  - allowed folders list    │                  │                          │
│  - fs ops: list/read/write │                  │ host tools: local_list,  │
│  - no shell, no delete     │                  │ local_read, local_write  │
└───────────────────────────┘                   └───────────┬─────────────┘
                                                            │ control socket
                                                       Sandbox runner
                                                   (stages files in /workspace/local)
```

- The CLI connects **out** to the server, so no ports open on the user's machine.
- The CLI only does file operations inside the folders the user chose: **no shell, no delete** by default. All processing still happens in the cloud sandbox.

## Steps

### 1. Pairing

1. User runs `npx software-factory-link`.
2. CLI shows a code and opens `https://app/link?code=ABCD-EFGH`.
3. Signed-in user confirms; server issues a long-lived device token bound to that user and device name; CLI stores it in the OS keychain (`keytar`).
4. Settings → Devices lists paired devices with "Revoke".

### 2. Choosing folders

- `sf-link add ~/Documents/Reports` (or pick in a small local web UI the CLI serves on `localhost`).
- The CLI keeps the list locally **and** reports it to the server; the server only ever asks for paths under those roots.
- Block sensitive paths whatever the user picks: `~/.ssh`, `~/.aws`, `~/.gnupg`, keychains, browser profiles, the CLI's own config.

### 3. Protocol

```ts
// server → link
{ op: "list";  reqId; path: string; recursive?: boolean }
{ op: "read";  reqId; path: string }                       // streamed in chunks
{ op: "write"; reqId; path: string; chunks…; expectedMtime?: number }
{ op: "stat";  reqId; path: string }
// link → server
{ reqId; ok: true; result } | { reqId; ok: false; error }
```

The CLI resolves every path with `realpath` and refuses anything outside an allowed root (symlinks included). `write` refuses if the file changed since it was read (`expectedMtime`), so the agent can't overwrite the user's newer edits.

### 4. Agent tools

Host tools exposed to the runner (Stage 11's `host_tool` channel):

| Tool | Tier | Does |
|---|---|---|
| `local_list({ path, recursive })` | auto | Lists names, sizes, modified times |
| `local_stage({ paths })` | auto | Copies files into `/workspace/local/…` in the sandbox |
| `local_write({ from, to })` | ask (first write per folder per session), then auto | Copies a sandbox file back to the computer |
| `local_delete` | never (v1) | The agent moves files to a `_to_delete/` folder instead and tells the user |

System prompt: work on staged copies; write results next to the originals as new files unless the user asked to change a file in place.

### 5. UI

- Composer "+" menu: "Add folder from your computer" (shows paired devices and their folders).
- Status chip: "💻 Dana's MacBook · online / offline".
- When the device is offline: "Your computer isn't connected. Open a terminal and run `sf-link`, or upload the files."

### 6. Packaging

- Publish to npm; also ship single-file binaries (`pkg` or Node SEA) for macOS (signed and notarised), Windows (signed) and Linux.
- Optional: run as a background service (`launchd`, Windows service, `systemd --user`).

## Option B outline (later)

- `window.showDirectoryPicker()` → handle stored in IndexedDB.
- The React app reads files and uploads them as in Stage 08; the server asks the page for writes over the WS, and the page writes with `createWritable()`.
- Only while the tab is open; Chrome/Edge only.

## Files

- `apps/link/` (new package: CLI)
- `apps/server/src/link/{registry,routes,tools}.ts`
- `sandbox/runner/src/tools/local.ts`
- `apps/web/src/pages/settings/Devices.tsx`, `components/AddFolderMenu.tsx`

## Tests

| Test | Expect |
|---|---|
| Server asks for `/etc/passwd` | CLI refuses |
| Symlink in an allowed folder to `~/.ssh/id_rsa` | Refused after `realpath` |
| Write after the user edited the file | Refused (mtime changed); agent re-reads |
| Revoked device token | Connection closed; CLI asks to pair again |
| Device offline mid-run | Tool error; agent tells the user |

## Done when

- [ ] A user pairs a device, adds a folder, and the agent reads files and writes results back.
- [ ] No path outside chosen folders is ever readable or writable.
- [ ] Nothing is deleted on the user's computer.

## Risks

- **Trust:** users are installing software that lets a cloud service touch their files. Keep the CLI small and open source, scope it tightly, and show a local log of every operation.
- **Large folders:** list lazily, stage only what's needed, and cap a single stage at 1 GB.
- **Corporate devices** may block unsigned binaries: signing and an MSI/PKG installer matter.

## Next

That's the full plan. See [the docs index](../README.md) for the overview.
