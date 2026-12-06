# Dashboards

A member builds pages of gadgets in a workspace. Each gadget runs a search as the person viewing, so a dashboard only ever shows what that person can read. The first gadget type, Work items, lists the work items a search query (or a saved search) finds, with a row limit and chosen columns, in the same table as the search results page.

## Sub-features

- `dash-list`: `Dashboards` in the sidebar, under Home, opens `/<workspace>/dashboards`: a `New dashboard` button and the viewer's own and shared dashboards as links. Members only; someone reading from outside has no entry and is sent away from the URL.
- `dash-create`: `New dashboard` asks for `textbox "Name"` and `Create dashboard` opens the new page at `/<workspace>/dashboards/<id>?edit=true`, in edit mode, with an empty state and `Add gadget`.
- `dash-gadget-add`: `Add gadget` opens `dialog "Add gadget"` with `textbox "Title"`, then the type's settings. For Work items: `combobox "Show"` (only when the viewer has saved searches: `A search query` or `A saved search`), `textbox "Search query"` or `combobox "Saved search"`, `combobox "Rows"` (5 to 50), and a `Columns besides key and title` group of checkboxes (Project, State, Assignee, Updated). A `Type` combobox appears once there is more than one gadget type.
- `dash-arrange`: in edit mode each gadget (`listitem "<title>"` in `list "Gadgets"`) has `toolbar "Arrange <title>"` with `Move <title> earlier`, `Move <title> later`, `Edit <title>` and `More for <title>` (`Wider`, `Narrower`, `Taller`, `Shorter`, `Remove`). Each change saves at once. `data-width` and `data-height` on the list item hold the size (1 to 4). `Done` leaves edit mode; `Edit` comes back to it. `More for this dashboard` has `Rename` and `Delete`.
- `dash-persist`: a reload shows the same order and sizes, and each gadget runs its query again.
- `dash-grid`: four columns when the page is at least 56rem wide, two from 42rem, one below. A gadget's width is clamped to the columns there are. Narrow gadgets drop the Project, Assignee and Updated columns first (container queries).
- `dash-phone`: at phone width, one column, a 16px gutter inside the app's pane, gadgets as tall as their content, no horizontal scroll.
- `dash-trends`: five more gadget types, picked with `combobox "Type"` in the Add gadget dialog. Each runs as the viewer, and a project or cycle the viewer can't read shows `This project isn't available to you. It may be private or gone.` (or `This cycle is gone.`) inside the gadget, not an error.
  - `Created vs completed`: `combobox "Project"` and `combobox "Period"` (`Last 30 days, per day` or `Last 90 days, per week`). Two lines with Created and Completed totals in the caption, and a `<project> insights` link to the Insights page for the same days. Completed counts what Insights' `Done in this period` counts.
  - `Cycle`: `combobox "Project"` and `combobox "Cycle"` (`The current cycle`, then the project's cycles, newest first). The cycle page's progress bar and `img "Burn-up: …"`, with a link to the cycle. With no running cycle: `No cycle is running in <project>.`
  - `Velocity`: `combobox "Project"` and `combobox "Show"` (3 to 12 cycles). The Cycles tab's committed and completed bars.
  - `Activity`: a `Projects (none means all)` group of checkboxes and `combobox "Events"`. The workspace activity feed's rows for those projects. Guests see `Activity is for the workspace's members.`
  - `My work`: `combobox "Items"`. The viewer's open assigned items, grouped by project, like Home's My work.
- `dash-shared`: a shared dashboard (the API's `dashboards/update` with `shared: true`; the sharing controls come with SMELP-331) opens read-only for other members: no `Edit`, no `Add gadget`, and a `Shared with the workspace` note. Their gadgets show only what they can read.

## How to get to it (user POV)

- `Dashboards` in the sidebar, under Home.
- A dashboard's URL, `/<workspace>/dashboards/<id>`, with `?edit=true` to open in edit mode (owner only).
- `Open in search` under a Work items gadget leads to the search results page with its query.
- `<project> insights` under a Created vs completed gadget, the cycle's name in a Cycle gadget, and `<project> cycles` under a Velocity gadget lead to those pages.

## Driving it with smelp-verify

Preconditions:

- The baseline seed. Work items to list are created through `rpc issue/create` as setup.

Steps:

- **Proven journey.** `journeys/dashboards.mjs` creates a dashboard from the sidebar, adds two Work items gadgets with different queries, moves one earlier and makes the other wider and taller, adds an item through the API, reloads, and checks the same order and sizes, the new item in its gadget, the stored layout through `rpc dashboards/get`, and the phone layout at 375px. It then sets up a running cycle with two estimated items (one done) through the API, adds a Created vs completed and a Cycle gadget through the dialog, and checks the completed total against Insights' `Done in this period` (followed through the gadget's link) and the burn-up label against the cycle page's.
- **Saved search.** Save a search on the results page first; `combobox "Show"` then appears in the Add gadget dialog. A gadget pointing at a saved search the viewer can't see shows `The saved search this gadget shows is gone or not shared.`
- **Read back.** `smelp-verify rpc dashboards/find '{"workspaceId":"verify_team"}'`, `rpc dashboards/get '{"id":"<id>"}'`, `rpc dashboards/gadgets/run '{"id":"<gadget id>"}'`, or `sql "select title, position, width, height from dashboard_gadget"`.

## Gotchas

- `getByRole("button", { name: "Edit" })` also matches `Edit <gadget title>`; pass `exact: true`.
- The arrange toolbar is a roving tab stop: only one of its buttons is in the tab order at a time. Click by name rather than tabbing.
- Gutters measured from the window include the app pane's 8px inset and 1px border on phones; measure from the pane.
