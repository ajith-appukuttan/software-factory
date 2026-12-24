import { expect, test, type Page } from "@playwright/test";

const shots = process.env.SF_SCREENSHOTS; // folder to save screenshots in, for design review

async function snap(page: Page, name: string) {
  if (shots) await import("node:fs").then((fs) => fs.mkdirSync(shots, { recursive: true }));
  if (shots) await page.screenshot({ path: `${shots}/${test.info().project.name}-${name}.png`, fullPage: false });
}

test("hand off a task, answer the agent's question, get the result", async ({ page, isMobile }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "What should we work on?" })).toBeVisible();
  await snap(page, "1-home");

  // Attach the notes before the first message.
  await page.getByLabel("Choose files to attach").setInputFiles({ name: "meeting_notes.md", mimeType: "text/markdown", buffer: Buffer.from("# Atlas sync\n\n- Budget approved: $240,000\n- Launch: March 3, 2027\n") });
  await expect(page.getByTestId("attachment")).toContainText("meeting_notes.md");
  await expect(page.getByTestId("attachment")).not.toContainText("%");
  await page.getByLabel("Message").fill("Turn my meeting notes into a one-page update");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/s\/s_/);
  await expect(page.getByTestId("attached-file")).toHaveText("meeting_notes.md");

  // The agent works, fails to find the notes, then asks a question.
  const question = page.getByTestId("question-card");
  await expect(question).toBeVisible();
  await expect(page.locator("[data-status=waiting]:visible").first()).toBeVisible();
  await expect(page).toHaveTitle(/Waiting for you/);
  await expect(page.getByTestId("tool-log").first()).toContainText("Read uploads/meeting_notes.md");
  await expect(page.getByTestId("tool-log").first()).not.toContainText("failed");
  // The agent's plan, kept with TaskCreate / TaskUpdate, shows in the Plan panel (a tab on phones).
  if (!isMobile) {
    const ticket = page.getByRole("complementary", { name: "Plan and files" });
    await expect(ticket.locator("[data-task-status]")).toHaveCount(4);
    await expect(ticket.locator("[data-task-status=in_progress]")).toContainText("Looking for the meeting notes");
  }
  // The server names the task (the fake model's title replaces the first-message one).
  await expect(page.getByRole("heading", { name: "Project Atlas weekly update" })).toBeVisible();
  if (!isMobile) await expect(page.getByRole("navigation", { name: "Tasks" }).getByText("Project Atlas weekly update")).toBeVisible();
  await snap(page, "2-question");

  await question.getByRole("radio", { name: "Whole team" }).click();
  await question.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("question-answered")).toContainText("Whole team");

  // Then it wants to delete a file from your uploads, which needs your yes.
  const approval = page.getByTestId("approval-card");
  await expect(approval).toContainText("Delete or overwrite your uploaded files");
  await expect(approval).toContainText("rm -f uploads/old_draft.md");
  await expect(page.locator("[data-status=waiting]:visible").first()).toBeVisible();
  await snap(page, "2b-approval");
  await approval.getByRole("button", { name: "Decline" }).click();
  await expect(page.getByTestId("approval-decided")).toContainText("You declined");
  await expect(page.getByTestId("tool-log").last()).toContainText("not run");

  // It finishes and reports back in markdown.
  await expect(page.locator("[data-status=done]:visible").first()).toBeVisible();
  const reply = page.getByTestId("assistant-message").last();
  await expect(reply).toContainText("I used your meeting notes");
  await expect(reply).toContainText("whole team");
  await expect(reply).toContainText("I kept your old draft");

  // The agent delivered a file: a card in the log, listed in the panel, previewable and downloadable.
  const card = page.getByTestId("file-card");
  await expect(card).toContainText("project_update.md");
  await expect(card).toContainText("Weekly update for whole team");
  const href = await card.getByRole("link", { name: "Download" }).getAttribute("href");
  const dl = await page.request.get(href!);
  expect(dl.status()).toBe(200);
  expect(await dl.text()).toContain("# Project Atlas: weekly update");
  await card.getByRole("button", { name: "Open" }).click();
  const preview = page.getByTestId("file-preview");
  await expect(preview.getByRole("heading", { name: "Project Atlas: weekly update" })).toBeVisible();
  await expect(preview.locator("table")).toBeVisible();
  await snap(page, "3b-preview");
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  await expect(reply.locator("table")).toBeVisible();
  await expect(page.getByTestId("tool-log").last()).toContainText("wc -w outputs/project_update.md");
  await expect(page.getByTestId("message-list")).not.toContainText("TaskCreate");
  if (isMobile) await page.getByRole("tab", { name: /Plan and files/ }).click();
  await expect(page.locator("[data-testid=ticket]:visible")).toContainText("4 of 4 done");
  await snap(page, "3-done");
  if (isMobile) await page.getByRole("tab", { name: "Work" }).click();

  // History survives a reload.
  const before = await page.getByTestId("message-list").locator("ol > li").count();
  await page.reload();
  await expect(page.getByTestId("assistant-message").last()).toContainText("whole team");
  await expect(page.getByTestId("message-list").locator("ol > li")).toHaveCount(before);

  // The task is listed with its name.
  if (isMobile) await page.getByRole("button", { name: "Show tasks" }).click();
  await expect(page.getByRole("navigation", { name: "Tasks" }).getByText("Project Atlas weekly update").first()).toBeVisible();
  if (isMobile) await snap(page, "4-drawer");
});

test("rename and delete a task", async ({ page, isMobile }) => {
  test.skip(isMobile, "same flow on desktop is enough");
  await page.goto("/");
  await page.getByLabel("Message").fill("Something to rename");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/s\/s_/);
  await expect(page.locator("[data-status=waiting]").first()).toBeVisible();

  await page.getByRole("button", { name: "Something to rename" }).click();
  const name = page.getByLabel("Task name");
  await name.fill("Renamed task");
  await name.press("Enter");
  await expect(page.getByRole("heading", { name: "Renamed task" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Tasks" }).getByText("Renamed task")).toBeVisible();

  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Delete task and files" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("navigation", { name: "Tasks" }).getByText("Renamed task")).toHaveCount(0);
});

test("a missing task says so", async ({ page }) => {
  await page.goto("/s/s_doesnotexist");
  await expect(page.getByText("This task doesn't exist any more.")).toBeVisible();
});

test("a question that needs the web is answered with sources", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Message").fill("What does the Acme Team plan cost?");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/s\/s_/);

  const log = page.getByTestId("tool-log").first();
  await expect(log).toContainText("Searched the web for Acme Team plan price");
  await expect(log).toContainText("Read acme.demo.test");
  await expect(page.getByText("costs $12 per user per month")).toBeVisible();

  // The pages it read, as links that open in a new tab.
  const sources = page.getByRole("region", { name: "Sources" });
  await expect(sources).toBeVisible();
  const link = sources.getByRole("link", { name: /acme\.demo\.test\s*Acme pricing/ });
  await expect(link).toHaveAttribute("href", /^http:\/\/acme\.demo\.test:\d+\/pricing$/);
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", /noopener/);
  await snap(page, "5-sources");
});

test("the agent asks for an app; connecting it lets the task continue", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Message").fill("Where is the team offsite?");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/s\/s_/);
  const taskUrl = page.url();

  // The agent can't see the notes yet, so it asks for the app.
  const card = page.getByTestId("connector-card");
  await expect(card).toContainText("Connect Fake Notes");
  await expect(card).toContainText("to search your notes for the offsite plans");
  await expect(page.getByText("isn't connected yet")).toBeVisible();
  await snap(page, "6-connect-card");

  // Sign in with the app (its own consent page), and come back to the task.
  await card.getByRole("link", { name: "Connect Fake Notes" }).click();
  await expect(page.getByText("Software Factory wants to search, read and create notes as you.")).toBeVisible();
  await page.getByRole("link", { name: "Allow" }).click();
  await expect(page).toHaveURL(new RegExp(`${taskUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\?connected=notes$`));
  await expect(card).toContainText("Fake Notes is connected.");

  await card.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("I've connected Fake Notes. Please continue.")).toBeVisible();
  const log = page.getByTestId("tool-log").last();
  await expect(log).toContainText("Used search notes (Notes)");
  await expect(page.getByText("Lisbon, 12-14 May")).toBeVisible();
  await expect(page.getByText("I ignored it")).toBeVisible();
  await expect(card.getByRole("button", { name: "Continue" })).toHaveCount(0);
  await snap(page, "7-after-connect");

  // The settings page shows it connected, and can disconnect it.
  await page.goto("/settings/connections");
  const row = page.getByTestId("app-notes");
  await expect(row).toContainText("Connected");
  await snap(page, "8-apps");
  page.once("dialog", (d) => void d.accept());
  await row.getByRole("button", { name: "Disconnect" }).click();
  await expect(row).toContainText("Not connected");
  await expect(row.getByRole("link", { name: "Connect" })).toBeVisible();
});

test("the browser: the person signs in during a hand-off, then approves the order", async ({ page, isMobile }) => {
  await page.goto("/");
  await page.getByLabel("Message").fill("Reorder printer paper from the supplier portal");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/s\/s_/);
  const sessionId = new URL(page.url()).pathname.split("/").pop()!;

  // The agent can't type passwords, so it hands the browser over.
  const card = page.getByTestId("handoff-card");
  await expect(card).toContainText("Sign in to the Papercorp supplier portal");
  const screen = card.getByTestId("takeover-screen");
  await expect(screen).toContainText("portal.papercorp.test");
  if (!isMobile) await expect(page.getByRole("complementary", { name: "Plan and files" }).getByTestId("browser-pane")).toContainText("portal.papercorp.test");
  await snap(page, "9-handoff");

  // The email field has focus on the page; type into the live screen.
  await screen.focus();
  await page.keyboard.type("dana@acme.example");
  await page.keyboard.press("Tab");
  await page.keyboard.type("hunter2");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(800);
  await card.getByRole("button", { name: "Done, give it back" }).click();
  await expect(page.getByTestId("handoff-ended")).toContainText("You gave the browser back");

  // Placing the order asks first, with a picture of the page.
  const approval = page.getByTestId("approval-card");
  await expect(approval).toContainText(/Buy or pay on portal\.papercorp\.test/);
  await expect(approval).toContainText('button "Place order"');
  await expect(approval.getByTestId("approval-screenshot")).toBeVisible();
  await snap(page, "10-order-approval");
  await approval.getByRole("button", { name: "Allow" }).click();
  await expect(page.getByText("I reordered 10 boxes of A4 printer paper")).toBeVisible();

  // What the person typed went to the page only: it's nowhere in the task's history.
  const events = await (await page.request.get(`/api/sessions/${sessionId}/events`)).text();
  expect(events).toContain("Place order");
  expect(events).not.toContain("hunter2");
  expect(events).not.toContain("dana@acme.example");
});

test("subagents: three researchers at once, then a reviewer, folded into cards", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Message").fill("Research our three competitors' prices");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/s\/s_/);

  // Three researchers start together and show as one group.
  const group = page.getByTestId("subagent-group").first();
  await expect(group.getByTestId("subagent-card")).toHaveCount(3);
  await expect(group.getByTestId("subagent-heading")).toContainText(/3 researchers: 3 running/);
  await expect(group).toContainText("Researcher: Acme pricing");
  await snap(page, "11-subagents-running");

  // When they're done: the reviewer gets its own card, and the answer comes.
  await expect(group.getByTestId("subagent-heading")).toHaveText("3 researchers finished");
  await expect(page.getByText("Initech is the cheapest")).toBeVisible({ timeout: 30_000 });
  const reviewer = page.getByTestId("subagent-group").nth(1).getByTestId("subagent-card");
  await expect(reviewer).toContainText("Reviewer: Check the price table");
  await expect(reviewer).toHaveAttribute("data-status", "completed");

  // Folded by default; open one to see its brief, its steps and its report.
  const acme = group.getByTestId("subagent-card").filter({ hasText: "Acme pricing" });
  await expect(acme).toContainText("Done, 2 steps");
  await expect(acme.getByTestId("subagent-details")).toHaveCount(0);
  await acme.getByRole("button", { name: /Researcher: Acme pricing/ }).click();
  const details = acme.getByTestId("subagent-details");
  await expect(details).toContainText("Find Acme's current list prices");
  await expect(details.getByTestId("tool-log")).toContainText("Searched the web for Acme pricing per user");
  await expect(details.getByTestId("subagent-report")).toContainText("Team $12, Business $24");
  await snap(page, "12-subagent-open");

  // The page the researchers read is listed as a source of the answer.
  await expect(page.getByRole("region", { name: "Sources" })).toContainText("acme.demo.test");
});

test("scheduled tasks: create one in the form, run it now, see the run", async ({ page, isMobile }, info) => {
  const name = `Support digest ${info.project.name}`;
  await page.goto("/schedules");
  await expect(page.getByRole("heading", { name: "Scheduled tasks" })).toBeVisible();
  await page.getByRole("button", { name: "New scheduled task" }).click();
  const form = page.getByTestId("schedule-form");
  await form.getByLabel("Name").fill(name);
  await form.getByLabel("What to do").fill("Summarise the past week's support tickets from the shared support folder and save it as outputs/support-summary.md.");
  await form.getByLabel("Repeat").selectOption("weekly");
  await form.getByLabel("Time", { exact: true }).fill("08:40");
  await form.getByRole("button", { name: "Fri" }).click(); // Monday is on already
  await expect(form.getByTestId("schedule-preview")).toContainText(/Every Monday and Friday at 8:40 AM \(.+\)/);
  await snap(page, "13-schedule-form");
  await form.getByRole("button", { name: "Create scheduled task" }).click();

  const row = page.getByTestId("schedule-row").filter({ hasText: name });
  await expect(row).toContainText(/Every Monday and Friday at 8:40 AM/);
  await expect(row.getByTestId("schedule-next")).toContainText(/Next run: (Mon|Fri), /);

  // Pause and resume.
  const toggle = row.getByRole("switch");
  await toggle.click();
  await expect(row.getByTestId("schedule-next")).toHaveText("Paused");
  await toggle.click();
  await expect(row.getByTestId("schedule-next")).toContainText("Next run:");

  // Run now: a new task that ran without anyone, marked as such.
  await row.getByRole("button", { name: "Run now" }).click();
  await expect(page).toHaveURL(/\/s\/s_/);
  await expect(page.getByTestId("scheduled-banner")).toContainText("A schedule started this task");
  await expect(page.getByText("37 support tickets this week")).toBeVisible();
  await expect(page.getByRole("heading", { name: new RegExp(name) })).toBeVisible();

  await page.goto("/schedules");
  await expect(row.getByTestId("schedule-runs")).toContainText("Done");
  if (!isMobile) await snap(page, "14-schedules-list");
});

test("scheduled tasks: the agent schedules one from a chat, after you allow it", async ({ page }, info) => {
  await page.goto("/");
  await page.getByLabel("Message").fill("Every Monday at 9am, send me a summary of the week's support tickets");
  await page.keyboard.press("Enter");
  const approval = page.getByTestId("approval-card");
  await expect(approval).toContainText('Create scheduled task "Weekly support summary"');
  await expect(approval).toContainText(/Every Monday at 9:00 AM \(.+\)/);
  await expect(approval).toContainText("Summarise the past week's support tickets");
  await snap(page, "15-schedule-approval");
  await approval.getByRole("button", { name: "Allow" }).click();
  await expect(page.getByText(/Weekly support summary runs every Monday at 9:00 AM/)).toBeVisible();

  await page.goto("/schedules");
  const rows = page.getByTestId("schedule-row").filter({ hasText: "Weekly support summary" });
  await expect(rows.first()).toContainText(/Every Monday at 9:00 AM/);
  expect(await rows.count()).toBe(info.project.name === "desktop" ? 1 : 2); // the projects share one server
});
