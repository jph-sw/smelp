# Search

A member finds work items by key, title, description or comment text across every project they're in from the search bar in the middle of the top nav. Each board also has its own search box that filters the cards in place.

## Sub-features

- `search-hint`: under two characters, the dropdown shows a hint, unless the box is empty and there are recent items.
- `search-recent`: with an empty box, the dropdown lists the last ten items opened in this workspace under `Recent`, newest first. The list is kept per person in this browser. Deleted or unreadable items drop out.
- `search-match`: a matching query lists results as options with the title, key, project and state. The key comes first, then title matches, then the rest by relevance.
- `search-full-text`: a word found only in a description or comment lists the item with a third line, `Description: …` or `Comment: …`, holding a short snippet without Markdown. Each word typed also matches longer words it starts.
- `search-filters`: the query can hold filters, alone or with text: `assignee:me|none|<name or email>`, `label:<name>`, `state:<name>` (quote names with spaces), `type:`, `priority:`, `project:<KEY>`, `cycle:<name>|current|none`, `module:<name>|none`, `reporter:` and `watcher:` (`me` or a member), `parent:<KEY>|none`, `created:`, `updated:`, `due:` and `completed:` (the day it last entered a completed state), each a day as `YYYY-MM-DD`, `today`, or days or weeks from the viewer's day like `-7d` or `+2w`, optionally after `<`, `<=`, `>` or `>=`, `estimate:<points>|none` with the same comparisons, `is:open`, `is:overdue`, `is:blocked` and `is:blocking` (open items with an open blocker, or blocking an open item), `has:attachment`, `has:comment`, `state-group:<backlog|unstarted|started|completed|cancelled>`, and `field:<name>=<value>` for a custom field, quoting a name or value with spaces (`field:"Customer tier"=Gold`): options by name, people by name, email or `me`, checkboxes by yes or no, other values exactly. An unknown field or option shows the server's message. The same filter twice matches either value, except days and estimates, whose bounds all apply. `sort:<field>`, or `sort:-<field>` for descending (priority, due, created, updated, estimate, rank), orders the whole result, with no due day or estimate last. It goes outside parentheses, once; `(type:bug sort:due)`, two sorts, or an unknown field shows a message. A search of only `sort:` lists every item in that order. `OR` (uppercase) between filters or groups matches either side, and parentheses group, like `(type:bug priority:urgent) OR assignee:me`; filters side by side bind tighter than `OR`. A minus before a filter, like `-label:bug`, or a group, like `-(priority:urgent)`, leaves out what it matches; `-bug` stays text. Plain text applies to the whole search. An unclosed `(`, a stray `)` or an `OR` with nothing on one side shows a message with an example. A search with no filters is all text, `OR` and parentheses included. Typing two letters of a filter, or its colon, lists completions under `Filters` (assignee, reporter, watcher, type, priority, project, is, has, state-group, cycle, module and sort values, `none` where it applies and `today` for days; labels, states, cycle and module names, parent keys, other days and estimates are typed out), keeping a leading minus and any opening parentheses, like `(pri` to `(priority:`. Choosing one completes the last word and keeps the dropdown open. A filter the server can't use, like `type:feature` or an unknown label, shows the server's message in the dropdown instead of results. MCP `search_work_items` takes the same syntax.
- `search-empty`: a query with no matches shows `No work items match “<query>”.`
- `search-open`: choosing a result (click, or ArrowDown then Enter) opens the work item and clears the bar.
- `search-shortcut`: pressing `/` anywhere outside a text field focuses the header bar without typing the slash. The bar shows a `/` hint while unfocused, from `md` width up.
- `search-board`: the board's `Search work items` box filters the cards by title or ID.
- `search-page`: Enter in the header bar with no option picked, or `All results for “<query>”` under the options, opens `/<workspace>/search?q=<query>`: a `Search query` searchbox, a status line (`2 work items`), and a table whose column headers (`Key`, `Title`, `Project`, `State`, `Assignee`, `Updated`) are sort links that set `order=` in the URL. Members only; a visitor from outside is sent away.
- `saved-search`: `Save search` on that page names the query and, for members and admins, can share it with the workspace. Saved searches list under a `Saved searches` heading in the sidebar (`list "Saved searches"`), links named `Personal search: <name>` or `Shared search: <name>`, opening the page with the stored query. The owner, and workspace admins for a shared one, get `More for <name>` with `Rename`, `Share with workspace` / `Stop sharing` and `Delete`. A shared search's results are still only what each viewer can read. MCP `list_saved_searches`, and `search_work_items` with `savedSearch`.
- `saved-search-subscribe`: with email set up, `More for <name>` also offers `Subscribe` (or `Subscription` once subscribed) to anyone who sees the search, and the results page shows a `Subscribe` / `Subscribed` button when the query is a saved search's. The dialog `Subscribe to "<name>"` has `combobox "Send"` (Daily, Weekly), `combobox "Day"` for weekly, `combobox "Time"`, `switch "Only when there are results"`, and `Unsubscribe` once subscribed. Times are in the browser's time zone. The scheduler that sends digests mails up to 50 results, run as the subscriber. Without email the control is hidden.

## How to get to it (user POV)

- The header search bar, on every workspace page.
- The searchbox above a project board, with the placeholder `Search by title or ID`.
- The results page at `/<workspace>/search?q=<query>`, and the `Saved searches` sidebar heading once something is saved.

## Driving it with smelp-verify

Preconditions:

- The baseline seed: `VER-1 Seeded work item` exists.

Steps:

- **Open.** On `/verify_team`, find `getByRole("banner").getByRole("combobox", { name: "Search work items" })`. Fill it with `s`. The dropdown shows `Type at least two characters, an ID like WEB-12, or a filter like assignee:me.`
- **Match.** Fill it with `seeded`. The listbox contains `option "Backlog Seeded work item VER-1 in Verification, Backlog"`.
- **Key match.** Fill it with `VER-1`. The same option appears.
- **Full text.** Post a comment on `VER-1` holding a made-up word, then search for it. The option for `VER-1` has a line starting `Comment: ` with the comment's words. `journeys/search-full-text.mjs` drives this.
- **Filters.** `journeys/search-filters.mjs` assigns `VER-1` to vera with a past due date, adds an overdue unassigned item, builds `assignee:me is:overdue` from the suggestions (click and ArrowDown+Enter), checks only `VER-1` is listed, then checks the messages for `label:nope` and `type:feature`.
- **Cycle, module, dates, minus.** Create a cycle around today (at most the span limit) and a module through `rpc`, put `VER-1` in both, add a second item in neither. Pick `cycle:` then `cycle:current` from the suggestions: only `VER-1`. `module:billing` lists `VER-1`, `-module:billing` only the other. `created:>=<today>` lists both, `created:<2020-01-01` none, `created:yesterday` shows `created:yesterday isn't a day.`, and `-loose` searches the text.
- **OR and groups.** Make `VER-1` yours, add an urgent bug, a low bug and an urgent task. `(type:bug priority:urgent) OR assignee:me` lists the urgent bug and `VER-1`; `type:bug -(priority:urgent)` only the low bug. `(type:bug` shows `Close every ( with a ), like …` and `type:bug OR` shows `Put OR between two filters or groups, …`.
- **More filters and sort.** Through `rpc`, give `VER-1` priority high and a due day three days ahead, and add a second item, urgent, due tomorrow, that vera watches, plus a third, urgent, due in a month. `watcher:me due:<=+1w sort:-priority` lists the urgent item due tomorrow first, then `VER-1`, and not the third. `sort:-priority` alone lists the urgent items first. Pick `sort:` then `sort:-priority` from the suggestions. `estimate:big` and `(type:bug sort:due)` show their messages.
- **No match.** Fill it with `volcano`. There are no options, and the dropdown shows `No work items match “volcano”.`
- **Open result.** Press ArrowDown, then Enter, or click the option. The URL becomes `/verify_team/browse/VER-1`, the detail page shows `textbox "Title"` holding `Seeded work item`, and the bar is empty.
- **Recent.** Open two work items, then press `/`. The listbox has a `Recent` group with the last opened item first. ArrowDown to an option and press Enter to open it. Focus leaves the bar, so the next `/` opens the list again. Typing replaces the group with results, and clearing the box brings it back.
- **Shortcut.** Click the page body and press `/`. The bar is focused and empty, and its `kbd` hint is hidden. `/` typed into `textbox "Add a comment"` or the New work item title stays in that field. The input has `aria-keyshortcuts="/"`.
- **Phone.** At 375px wide, the sidebar trigger, workspace switcher, search bar, Inbox and Account menu all fit without horizontal scroll.
- **Board filter.** On `/verify_team/projects/VER`, fill `getByRole("main").getByRole("searchbox", { name: "Search work items" })` with `seeded`. Only `VER-1` stays on the board.
- **Results page and saved searches.** Fill the header bar and press Enter: the URL becomes `/verify_team/search?q=<query>`. Click `link "Title"` to sort. Press `Save search`, fill `textbox "Name"`, flip the `switch` to share, and press the dialog's `Save search`. The sidebar gets `list "Saved searches"` and the heading becomes the name. Reload, go Home, click the saved link: the same results. For a second member, create an invite link (see invites.md), sign up `--fresh`, add them to `VER` with `rpc projectMembers/add`, sign in `--fresh`: the link reads `Shared search: <name>`, has no `More for` menu, and a private project's items stay out. With email off (the default) that member has no `More for` menu. Read back with `rpc savedSearches/find '{"workspaceId":"verify_team"}'`.
- **Saved search subscriptions.** Email is off in a plain run, so the control is hidden. To see it, start a local SMTP listener and launch with `SMTP_HOST=127.0.0.1 SMTP_PORT=<port> SMTP_FROM="smelp <smelp@verify.test>" SMTP_REQUIRE_TLS=false APP_URL=<any>` in the environment; `launch` passes it to the server. Open `More for <name>` → `Subscribe`, pick a schedule and press `Subscribe`; the results page then shows `Subscribed`. Read back `subscription` on `rpc savedSearches/find`. A send waits for the scheduled hour; the timing is covered by `apps/api/test/email.test.ts`.
- **Proof.** `aria("results", page.getByRole("listbox"))` and screenshots at desktop and phone width. Cross-check with `smelp-verify rpc issues/search '{"workspaceId":"verify_team","query":"seeded"}'`.

## Gotchas

- The header bar is a `combobox`. The board's box is a `searchbox` with the same name. Scope to `banner` or `main`.
- Playwright types with a US layout. To check a German QWERTZ slash (Shift+7), dispatch `keydown` with `key: "/"`, `code: "Digit7"`, `shiftKey: true` on the focused element. It should focus the bar, and US `Shift+Slash` (a `?`) should not.
- The `kbd` hint's text wraps `/` in bidi isolation marks (U+2066, U+2069). Strip them before comparing.
- A refused filter logs a 400 in the console. That's the expected answer, not a failure.
- Results update after a debounce. Wait for an option or the empty text, not a fixed sleep.
- After `Rename`, wait for the dialog to close before opening the `More for` menu again, or the click lands during the close and the menu doesn't open.
- Archived projects are left out of search. To verify archiving, check that their items disappear.
