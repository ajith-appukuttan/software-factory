# Software Factory docs

| Document | What it covers |
|---|---|
| [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) | The whole plan on one page: stack, layout, stage summaries |
| [ARCHITECTURE.md](./ARCHITECTURE.md) | Parts, data flow, event model, permissions, data model, security boundaries, decisions |
| [stages/](./stages) | One detailed file per stage, in build order |

## Stages

| # | Stage | Weeks | Depends on | Phase |
|---|---|---|---|---|
| 00 | [Repo and tooling](./stages/00-repo-and-tooling.md) | 0.5 | — | Spike |
| 01 | [Agent loop CLI spike](./stages/01-agent-loop-cli-spike.md) | 1 | 00 | Spike |
| 02 | [Eval harness](./stages/02-eval-harness.md) | 0.5 | 01 | Spike |
| 03 | [Sandbox](./stages/03-sandbox.md) | 1.5 | 01 | MVP · critical path |
| 04 | [Server API and event streaming](./stages/04-server-api-and-event-streaming.md) | 1 | 01, 03 | MVP |
| 05 | [React chat UI](./stages/05-react-chat-ui.md) | 1.5 | 04 | MVP |
| 06 | [Permission engine and approval cards](./stages/06-permission-engine.md) | 1 | 03, 04, 05 | MVP · critical path |
| 07 | [Task list panel](./stages/07-task-list-panel.md) | 0.5 | 05 | MVP |
| 08 | [Files: uploads, delivery, preview](./stages/08-files.md) | 1 | 03, 05 | MVP |
| 09 | [Persistence](./stages/09-persistence.md) | 1 | 04 | MVP |
| 10 | [Skills](./stages/10-skills.md) | 1 | 03, 08 | MVP |
| 11 | [Web search and fetch](./stages/11-web-search-and-fetch.md) | 0.5 | 06 | Integrations |
| 12 | [MCP connectors](./stages/12-mcp-connectors.md) | 2 | 06, 09 | Integrations |
| 13 | [Browser tool](./stages/13-browser-tool.md) | 1.5 | 03, 06 | Integrations |
| 14 | [Subagents](./stages/14-subagents.md) | 1 | 01, 04 | Integrations |
| 15 | [Scheduled tasks](./stages/15-scheduled-tasks.md) | 1.5 | 09 | Autonomy |
| 16 | [Auth, multi-user, deployment](./stages/16-auth-multi-user-deployment.md) | 2 | 09 | MVP / Autonomy |
| 17 | [Local folder access (optional)](./stages/17-local-folder-access.md) | 2 | 16 | Later |

Each stage file has the same sections: **Goal, Why, Design, Steps, Files, Tests, Done when, Risks, Next.**
