# Notes for agents

## ui-sdk

The web app's components are built on [ui-sdk](https://ui-sdk.dev) (`@ui-sdk/react` and `@ui-sdk/core`).

Before using ui-sdk, follow the ui-sdk skill if it's installed (`.agents/skills/ui-sdk`), and read `node_modules/@ui-sdk/react/docs/llms.txt`. To build a new component, also search `node_modules/@ui-sdk/react/docs/core.md` by heading, and read `rendering.md` next to it.

The packages are installed in `apps/web`, so the docs are in `apps/web/node_modules/@ui-sdk/react/docs/`.

## Work tracking

Track your work using the public facing smelp instance, through the MCP server at `https://smelp.philipps.io/mcp`.

Important: the workspace and project are public for read-only access if there is no authentication present.

Work is tracked as SMELP items (workspace `smelp`, project `SMELP`), readable at `https://smelp.philipps.io/smelp/browse/SMELP-<n>`.

- **Before starting:** search for an open item that covers the work (`search_work_items`, matching titles only, so try a synonym). If none exists, create one. Pick the type: `bug` for something that works wrongly, `story` for new user-facing behavior, `task` for internal work, `epic` for a goal that takes several independently shippable PRs.
- **Writing an item:** the title says what will be true afterwards, in plain words, under about 70 characters. The description gives the problem, the files to change, and a final line `Done when` with an observable check.
- **Epics** hold no work of their own. Each sub-item is one PR's worth of work and starts with `Part of [SMELP-<epic>](…).`
- **States:** `Backlog → Todo → In Progress → Done`. Move an item to `In Progress` when you start it. Comment with the PR link when it opens. It moves to `Done` when the PR merges.
- **Follow-up work** you find mid-task becomes a new item. Don't widen the current diff to include it.

## Making a change

- Branch from `origin/main`, ideally in a fresh worktree. Start the branch name with a Conventional Commits type (`feat/`, `fix/`, `refactor/`, `test/`, `docs/`, `chore/`).
- Verify with `bun run test && bun run lint && bun run typecheck`. For a change a user can see in `apps/web` or reach through `apps/api`, also run the verify-smelp steps in `.agents/skills/verify-smelp/SKILL.md` (a disposable instance driven in headless Chromium). Unit tests alone don't prove a UI change.
- `apps/web` tests run in their own process with the Happy DOM preload in `apps/web/bunfig.toml`, so a bare `bun test` at the repo root fails them. Use `bun run test`, or `bun test` inside `apps/web`.
- Schema changes need a migration from `bun run migrate:new`. Keep existing data upgradeable: releases run `bun run test:upgrade <previous tag>`.
- If you change what an oRPC procedure accepts or returns, check that the tool descriptions in `apps/api/src/lib/mcp.ts` still match.
- Don't edit `CHANGELOG.md`. Release PRs write it.

## Pull requests

- The body's first line links the item: `Fixes [SMELP-<n>](https://smelp.philipps.io/smelp/browse/SMELP-<n>).` Use `Part of` when the PR covers only some of the item. For a sub-item, also add `Part of epic [SMELP-<epic>](…).` on the next line. The sync skill relies on this link to move the item to `Done` on merge.
- Sections, in order: `## Why` (open with the goal), `## What changed`, `## Scope`, `## Blast Radius`, `## Verification`.
- Open the PR ready for review, not as a draft, against `main`. Don't merge it unless asked.

## Skills

Skills live in `.agents/skills/`. Claude Code reads them through symlinks in `.claude/skills/`. The smelp workflow has its own skills, which give the full steps:

- `smelp-ticket`: file an item.
- `smelp-work`: take an item from its key to an open PR.
- `smelp-do`: file and build in one run.
- `smelp-sync`: reconcile item states with merged PRs.
- `verify-smelp`: drive a disposable instance end to end.

If a skill is missing for your agent, follow the summary above instead.
