---
name: smelp-ticket
description: Turn a feature idea, bug report or chore the user has in mind into a work item in the SMELP project on the production smelp instance (smelp.philipps.io), through the smelp MCP tools. Use whenever the user says "create a ticket/item/issue for…", "add this to smelp", "track this", "put it on the board", "file a bug", describes something smelp should do or a defect they noticed and wants it remembered, wants a big idea broken down into an epic with sub-items ("make an epic for…", "split this into tickets"), or when you discover follow-up work mid-task that should be tracked instead of done now. Not for doing the work (that is smelp-work, or smelp-do to file and build in one go) or for syncing states with merged PRs (that is smelp-sync).
---

# Create a SMELP work item

smelp's own development is tracked on the production instance, workspace `smelp`, project key `SMELP`. The `mcp__smelp__*` tools act on that instance as the user, so everything you create shows under their name on a board other people can read. Write each item so that a later agent, given only the key, can do the work without asking what was meant.

## Steps

1. **Understand the idea.** Work out what the user wants changed, who notices it, and how they'd know it's done. If the idea is one sentence, that's normal. Fill the gaps from the codebase rather than asking (step 2). Ask the user only about genuine product calls you can't infer, such as which of two behaviors they want.

2. **Ground it in the code.** Spend a few minutes finding where the change lives: the route, component, API procedure or package. Concrete paths and current behavior make the item far more useful than a restated idea, and they often reveal that the "feature" is half built or the "bug" has an obvious cause. Keep it light. You're scoping, not implementing.

3. **Check for duplicates.** `mcp__smelp__search_work_items` with `project: "SMELP"` and two or three distinctive words from the title. Search matches titles only, so try a synonym too. If an open item already covers it, tell the user and offer to add a comment or extend its description instead of creating a second one.

4. **Pick the type.**
   - `bug`: something that works wrongly today.
   - `story`: new user-facing behavior.
   - `task`: internal work with no visible behavior change (refactor, tests, tooling, docs, release).
   - `epic`: a goal that takes several independently shippable items (several PRs) to reach. See "Epics and sub-items" below.

5. **Write the item.**
   - **Title.** What will be true afterwards, in plain words, under about 70 characters. "Filter and sort a work item's activity", not "Activity improvements". For a bug, describe the wrong behavior: "Board/List toggle highlights both options".
   - **Description** (Markdown), in this order:
     1. The problem or need today, in 1–3 sentences. For a bug, the steps to see it, what happens and what should happen.
     2. What to change, with the file paths you found (`apps/web/src/routes/account.tsx`). Name options if there's a real choice, without deciding product calls for the user.
     3. A final line starting `Done when` that names an observable check: behavior in the app, a test that fails without the change, `bun run lint` passing.

     Keep it short. A reviewer should read it in under a minute. Here is one from the board, to match its tone:

     > Eight `biome-ignore` comments give the placeholder reason `<TODO>`, so the suppressions have no justification.
     >
     > - `packages/auth/src/index.ts` (two places, ~lines 277 and 289): the non-null assertions … can be written without suppressing the rule.
     > - …
     >
     > Done when the `<TODO>` reasons are gone and `bun run lint` still passes.

   - **State.** Leave it out, so it lands in the default `Backlog`. Use `Todo` only when the user says it's next, and `In Progress` only when you're about to start it in this session.
   - **Assignee.** Leave it out unless the user names someone.

6. **Create it** with `mcp__smelp__create_work_item` (`project: "SMELP"`, `title`, `type`, `description`). If the user gave several unrelated ideas at once, create one item each, in parallel calls. If one idea has parts that ship independently, give it an epic with sub-items (next section) instead of several loose items.

7. **Report back** with the key and its link, `https://smelp.philipps.io/smelp/browse/SMELP-<n>`, the type, and one line on anything you found while scoping that changes the picture (it's already half done, it's bigger than it sounds, there's an open question for the user). For an epic, list its sub-items as key, title and link, in the order they should be done.

## Epics and sub-items

smelp items can have a parent. The parent shows its children as sub-items, and the board can group by it. Use this so related work stays together on the board, instead of a run of loose items that only make sense side by side.

**When to use what:**

- **Epic with sub-items.** The idea needs two or more PRs that can each merge and ship alone, like "import from Jira" split into CSV parsing, field mapping and the import UI. The epic holds the goal. Each sub-item is a normal `story`, `bug` or `task` that a later agent can pick up alone.
- **Sub-items under a story, bug or task.** Do this only when one item turns out to have a separate piece that deserves its own PR and state, such as a migration that has to land first. Don't split a one-PR change into sub-items to make it look tracked.
- **Neither.** One PR's worth of work stays a single item, even when the work has several steps. Steps go in the description.

**The epic's description.** It holds the goal, why it matters, and what's out of scope, then a `## Sub-items` checklist in the order to do them (`- [ ] [SMELP-41](https://smelp.philipps.io/smelp/browse/SMELP-41) Parse Jira CSV exports`). Its `Done when` line is "every sub-item is Done", plus any check that only makes sense once they're all in. Give the epic no work of its own. Anything that needs doing is a sub-item.

**Each sub-item** follows step 5 like any other item, and stands alone. Restate the context it needs instead of writing "see the epic". The description's first line is `Part of [SMELP-<epic>](https://smelp.philipps.io/smelp/browse/SMELP-<epic>).` Say it in the description when one sub-item has to merge before another.

**Order of calls:**

1. Search for duplicates for the epic and for each part (step 3). An existing open item can become a sub-item instead of being created again.
2. Create the epic first, so its key exists.
3. Create the sub-items in parallel, each with the parent set (see below).
4. Rewrite the epic's description with the `## Sub-items` checklist filled in. `description` replaces the whole text, so send the full description again.

**Setting the parent.** Look at the `mcp__smelp__create_work_item` and `mcp__smelp__update_work_item` schemas. If they take a `parent` field, pass the epic's key there. That's the real link. Set it on existing items you're adopting with `update_work_item`. If they don't take one yet (support is coming in SMELP-79), the `Part of` line and the epic's checklist are the link. Tell the user in your report that the parent still has to be set by hand in each sub-item's Parent field on the web, and name the keys.

**Adding to an existing epic later.** Create the new sub-item the same way, then fetch the epic and add a line to its checklist, keeping everything else. When the user names an epic for new work ("add this to the Jira import epic"), find it with `search_work_items` and make the new item its sub-item.

## When you're mid-task

If you're working on something else and spot follow-up work, create the item instead of widening the current change, and mention its key in your reply and in the PR's Scope section. If the item you're working on is itself a sub-item, make the follow-up a sub-item of the same epic. If the follow-up only finishes your current item, make it a sub-item of your current item. Keep the same quality bar. A vague "clean this up later" item is worse than none.

## If the tools fail

If `mcp__smelp__*` tools are missing, search for them with ToolSearch (`+smelp`) first, since the MCP server may still be connecting. If they're still unavailable or return an auth error, give the user the drafted title, type and description so nothing is lost, and say what failed.
