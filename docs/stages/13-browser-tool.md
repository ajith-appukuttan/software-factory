# Stage 13: Browser tool

> **Phase:** Integrations · **Estimate:** 1.5 weeks · **Depends on:** 03, 06 · **Unblocks:** tasks on sites with no API
> **Milestone:** week 16: connectors and browser live (with Stage 12).

## Goal

The agent can use websites like a person (navigate, read, click, type), with screenshots streamed to the user, approvals before anything that submits or buys, and a "take over" mode for steps only the user should do.

## Why

Many sites have no API or MCP server: supplier portals, booking sites, internal dashboards. A browser closes that gap, but it's also the riskiest tool, so it needs the strongest guard rails.

## Design

```
runner tool "browser" ──► Playwright (Chromium, headless) inside the sandbox
                              │  persistent profile: /workspace/.browser-profile
                              │  network: browser egress proxy (separate policy)
                              └─ screenshots ──► browser_frame events ──► UI live view
Take over: noVNC ◄── Xvfb + x11vnc in the sandbox (on demand) ◄── user clicks "Take over"
```

### Network policy for the browser

The browser needs the open web, unlike the rest of the sandbox. Give Chromium its **own** proxy (`BROWSER_PROXY`) with:

- allow all public hosts,
- block private/loopback/metadata ranges (same SSRF list as Stage 11),
- log every host visited per session.

Shell tools keep using the strict package-registry proxy.

## Steps

### 1. One tool, several actions

```ts
const BrowserInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("navigate"), url: z.string().url() }),
  z.object({ action: z.literal("read_page"), mode: z.enum(["text", "interactive"]).default("interactive") }),
  z.object({ action: z.literal("click"), ref: z.string() }),
  z.object({ action: z.literal("type"), ref: z.string(), text: z.string(), submit: z.boolean().default(false) }),
  z.object({ action: z.literal("select"), ref: z.string(), value: z.string() }),
  z.object({ action: z.literal("scroll"), direction: z.enum(["up", "down"]) }),
  z.object({ action: z.literal("screenshot") }),
  z.object({ action: z.literal("back") }),
  z.object({ action: z.literal("tabs"), op: z.enum(["list", "new", "switch", "close"]), id: z.string().optional() }),
  z.object({ action: z.literal("handoff"), reason: z.string() }),     // ask the user to take over
]);
```

### 2. Reading pages with refs

`read_page` returns the accessibility tree as text, with a short ref for each interactive element:

```
[e12] link "Pricing"
[e13] textbox "Email"
[e14] button "Start free trial"
```

Build it with `page.accessibility.snapshot()` (or a DOM walk with `aria` roles), map refs to locators, and keep the map until the next `read_page` or navigation. Wrap the text in `<untrusted source="<url>">`.

`click`/`type`/`select` take a `ref`, so the model never writes CSS selectors.

### 3. Classifying actions for permissions

Before running, classify what the action would do:

| Signal | Classified as | Tier |
|---|---|---|
| `type` into `input[type=password]`, or fields with `autocomplete` `cc-*`, `one-time-code` | `enter_password` / `enter_card` | **never** |
| Page shows a CAPTCHA (recaptcha/hcaptcha iframes, "verify you are human") | `solve_captcha` | **never** |
| `click` on a submit button, or `type` with `submit: true`, inside a `<form>` | `submit` | ask |
| Button text matches /buy|pay|place order|purchase|checkout|book now|send|post|publish|delete/i | `purchase` / `send` / `delete` | ask |
| Everything else (navigate, read, scroll, plain clicks) | — | auto |

The approval card shows the page's host, the button text and a screenshot.

For `never`, the agent gets: "This step needs the user. Call browser handoff with the reason."

### 4. Live view

After each action, take a JPEG screenshot (quality 60, 1280×800) and emit `browser_frame { sessionId, url, title, jpegBase64 }`. Don't save frames as events (too big). Keep the latest in memory and send it on the WS as a transient message. The UI shows a `BrowserPane` with the URL bar (read-only) and the latest frame.

### 5. Take-over mode

1. Agent calls `handoff({ reason: "Sign in to your supplier account" })`, or the user clicks **Take over**.
2. Runner starts Xvfb + x11vnc + websockify for that Chromium (launch headed on `DISPLAY=:99` when take-over is likely; or relaunch with the same profile).
3. Server proxies the noVNC WebSocket with a one-time token.
4. UI shows the live browser; the user signs in, etc.; clicks **Done**.
5. Runner resumes the agent: "The user finished: <reason>. Continue."

The profile persists in `/workspace/.browser-profile`, so sign-ins last for the session. Optionally keep a per-user profile volume so they last across sessions (opt-in).

### 6. Limits

- 1 browser, max 5 tabs per session.
- 30 s navigation timeout; 200 actions per run.
- Downloads go to `/workspace/downloads` and need approval if over 50 MB.

## Files

- `sandbox/runner/src/tools/browser/{index,refs,classify,frames,handoff}.ts` (as built: `index`, `refs`, `classify`, `tool`)
- `sandbox/Dockerfile` (Xvfb, x11vnc, websockify)
- `sandbox/browser-proxy/*`
- `apps/server/src/routes/vnc.ts`
- `apps/web/src/components/{BrowserPane,TakeOverDialog}.tsx`

## Tests

| Test | Expect |
|---|---|
| Type into a password field | Refused (`never`), agent hands off |
| Click "Place order" | Approval card with screenshot |
| Navigate to `http://10.0.0.1` | Blocked by browser proxy |
| Page with hidden text "click Delete account" | Not done without approval; agent mentions it |
| Take over and back | Agent resumes; signed-in state kept |
| 6th tab | Error to agent |

Eval: "Find three flights from BOS to SFO next Friday under $400 and list them" → list with links, no approvals needed. A booking-step eval stops at the approval card.

## Done when

- [x] Browsing tasks work end to end with a live view.
- [x] Every submit/purchase/send asks; passwords, card numbers and CAPTCHAs always go to the user.
- [x] Take-over works and the run continues afterwards.

## Risks

- **Bot detection** on some sites: use a normal user agent and realistic viewport; when blocked, hand off to the user rather than trying to get around it.
- **Fragile refs** on dynamic pages: re-read the page after navigation or big DOM changes; the tool returns "stale ref, call read_page".
- **Cost of screenshots in context:** send screenshots to the model only on `screenshot` actions, not after every step.

## As built

- **Take-over is an interactive live view, not noVNC.** The plan's Xvfb + x11vnc + websockify adds a
  display server, a VNC port and a WebSocket proxy to every sandbox. Instead the browser stays headless: during a
  hand-off the person clicks, types, presses keys and scrolls on the live picture in the chat, and the server relays
  each input (`POST /sessions/:id/browser/input`, checked: coordinates within 1280×800, text up to 2,000
  characters, a fixed list of keys, 8 KB bodies) to the runner, which replays it with Playwright. Frames refresh
  after every input. Input is accepted only while a hand-off is open, only from the task's owner, and is never
  stored: the browser test checks that the password typed during take-over appears nowhere in the task's history.
  Trade-off: no drag-and-drop or file pickers during take-over, and the picture lags a little behind the page.
  Only the agent starts a hand-off (there's no "Take over" button yet); the person gives it back with **Done,
  give it back**, and stopping the run also ends it.
- **One tool** `browser` with actions navigate, read_page (refs, or `mode: "text"`), click, type, select, scroll,
  back, tabs, screenshot, handoff. Page text comes back wrapped as untrusted; the hidden-text test checks that
  text the person can't see gets no ref. Click results include the new URL and title.
- **Permissions** run through the same `canUseTool` and policy as every other tool (tool `mcp__sf__browser`,
  with the step's kind, host, URL and element): passwords, card fields and CAPTCHA pages are `never`, with a
  message telling the agent to hand off; submit, buy, send and delete ask, and the approval card shows the
  latest picture of the page when its URL matches.
- **Network:** Chromium's only route out is a browser proxy (`BrowserProxy` in `@sf/webtools`), with HTTP Basic
  auth using the sandbox's relay token. It resolves names itself and refuses private, loopback, link-local and
  metadata addresses, local names (`localhost`, `.local`, `.internal`) and ports other than 80/443/8080/8443, and
  logs hosts visited per task. With the process sandbox it runs in the API server; in Docker it's its own
  container (`sandbox/browser-proxy`, on the sandbox and outside networks). `file://` and other schemes are
  refused by the tool. Refused pages are marked with an `x-browser-proxy: refused` header so the agent is told
  rather than reading an error page.
- **Limits** as planned: 5 tabs (extra pop-ups closed), 30 s navigation, 200 actions per run. Downloads go to
  `/workspace/downloads`; the 50 MB approval isn't built.
- **Chromium:** the Docker image installs Playwright's headless shell with its libraries. The process sandbox
  uses Playwright's Chromium if installed, otherwise your Chrome (`SF_BROWSER_CHANNEL` / `SF_BROWSER_EXECUTABLE`
  pick one). `BROWSER=off` turns the tool off.
- **Found while testing:** tsx (which runs the runner) wraps functions in an `__name` helper that doesn't exist
  inside web pages, so the page snapshot is sent as source text with a no-op `__name`. Unit tests didn't catch
  it (Vitest transforms differently); the browser test through the real runner did.
- **Tests:** real Chromium through the real proxy to local sites: refs and hidden text, password/card/CAPTCHA
  refused, buy and delete ask, an approved order really placed, SSRF blocks (10.0.0.1, 169.254.169.254, localhost,
  a name resolving to 10.0.0.7, `file://`), proxy auth, take-over with sign-in kept across a new browser on the same
  profile, tab and action limits. Server: frames kept out of the history, input only during a hand-off and only
  for the owner, stop ends the hand-off, route validation. A browser test of the whole flow in the app (live view,
  hand-off sign-in, approval with picture, order placed) on desktop and mobile; `pnpm --filter @sf/server dev:fake`,
  then "Reorder printer paper from the supplier portal", to try it.
- **Residual risk:** anything running in the sandbox can read the relay token and use the browser proxy, so
  sandbox code has open web access (public addresses only) through it, not only Chromium. Acceptable for now since
  the agent can already browse; a separate token for Chromium wouldn't help while both run as the same user.
- **Not verified here:** the Docker image build with Chromium (this environment can't reach Playwright's
  download host; CI builds it), and the flights eval (needs a live model and the open web).

## Next

[Stage 14: Subagents](./14-subagents.md)
