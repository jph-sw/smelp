# Dashboards

A member builds pages of gadgets in a workspace. Each gadget runs a search as the person viewing, so a dashboard only ever shows what that person can read. Work items lists the work items a search query (or a saved search) finds, with a row limit and chosen columns, in the same table as the search results page. Count, Breakdown and Two-way table count every match through `issues/count` (no 50-item cap).

## Sub-features

- `dash-list`: `Dashboards` in the sidebar, under Home, opens `/<workspace>/dashboards`: a `New dashboard` button and the viewer's own and shared dashboards as links. Members only; someone reading from outside has no entry and is sent away from the URL.
- `dash-create`: `New dashboard` asks for `textbox "Name"` and `Create dashboard` opens the new page at `/<workspace>/dashboards/<id>?edit=true`, in edit mode, with an empty state and `Add gadget`.
- `dash-gadget-add`: `Add gadget` opens `dialog "Add gadget"` with `textbox "Title"`, then the type's settings. For Work items: `combobox "Show"` (only when the viewer has saved searches: `A search query` or `A saved search`), `textbox "Search query"` or `combobox "Saved search"`, `combobox "Rows"` (5 to 50), and a `Columns besides key and title` group of checkboxes (Project, State, Assignee, Updated). A `Type` combobox appears once there is more than one gadget type.
- `dash-arrange`: in edit mode each gadget (`listitem "<title>"` in `list "Gadgets"`) has `toolbar "Arrange <title>"` with `Move <title> earlier`, `Move <title> later`, `Edit <title>` and `More for <title>` (`Wider`, `Narrower`, `Taller`, `Shorter`, `Remove`). Each change saves at once. `data-width` and `data-height` on the list item hold the size (1 to 4). `Done` leaves edit mode; `Edit` comes back to it. `More for this dashboard` has `Rename` and `Delete`.
- `dash-persist`: a reload shows the same order and sizes, and each gadget runs its query again.
- `dash-grid`: four columns when the page is at least 56rem wide, two from 42rem, one below. A gadget's width is clamped to the columns there are. Narrow gadgets drop the Project, Assignee and Updated columns first (container queries).
- `dash-phone`: at phone width, one column, a 16px gutter inside the app's pane, gadgets as tall as their content, no horizontal scroll.
- `dash-count`: Type `Count`. One number for a query, `N work items`, and with `Show how many were created in the last 7 days` on (the default) `<n> created since <day>`: the matches created today or in the 6 days before. It doesn't claim what matched a week ago.
- `dash-breakdown`: Type `Breakdown`, with `combobox "Group by"` (State, Assignee, Priority, Type, Label, Project, Cycle, Module) and `combobox "Chart"` (Donut, Bars). The donut has `list "Work items by <field>"` as its legend: a swatch, the value, `count · percent`, each a link named `<value>: <n> work items, open in search`. Clicking a ring segment or a legend link opens `/<workspace>/search?q=<query> <filter>`, like `is:open assignee:"vera"`. Past 7 values the rest fold into `<n> more` (grey, not a link). Bars show up to 12 rows. A value search can't name (`No label`) is text, not a link.
- `dash-table`: Type `Two-way table`, with `combobox "Rows"` and `combobox "Columns"` (picking the other's field swaps them). A table with row headers, column headers and a Total column; each non-zero count links to the search with both values added. An OR query is wrapped in parentheses first.
- `dash-shared`: a shared dashboard (the API's `dashboards/update` with `shared: true`; the sharing controls come with SMELP-331) opens read-only for other members: no `Edit`, no `Add gadget`, and a `Shared with the workspace` note. Their gadgets show only what they can read.

## How to get to it (user POV)

- `Dashboards` in the sidebar, under Home.
- A dashboard's URL, `/<workspace>/dashboards/<id>`, with `?edit=true` to open in edit mode (owner only).
- `Open in search` under a Work items gadget leads to the search results page with its query.

## Driving it with smelp-verify

Preconditions:

- The baseline seed. Work items to list are created through `rpc issue/create` as setup.

Steps:

- **Proven journey.** `journeys/dashboards.mjs` creates a dashboard from the sidebar, adds two Work items gadgets with different queries, moves one earlier and makes the other wider and taller, adds an item through the API, reloads, and checks the same order and sizes, the new item in its gadget, the stored layout through `rpc dashboards/get`, and the phone layout at 375px. It then adds a Count of `type:bug is:open`, a Breakdown donut of `is:open` by assignee and a Two-way table, checks them against `rpc issues/count`, clicks vera's ring segment (computed from the circle's dash offset) through to the search, and compares the series colour in dark mode.
- **Saved search.** Save a search on the results page first; `combobox "Show"` then appears in the Add gadget dialog. A gadget pointing at a saved search the viewer can't see shows `The saved search this gadget shows is gone or not shared.`
- **Read back.** `smelp-verify rpc dashboards/find '{"workspaceId":"verify_team"}'`, `rpc dashboards/get '{"id":"<id>"}'`, `rpc dashboards/gadgets/run '{"id":"<gadget id>"}'`, `rpc issues/count '{"workspaceId":"verify_team","query":"is:open","groupBy":["assignee"]}'`, or `sql "select title, position, width, height from dashboard_gadget"`.

## Gotchas

- `getByRole("button", { name: "Edit" })` also matches `Edit <gadget title>`; pass `exact: true`.
- The arrange toolbar is a roving tab stop: only one of its buttons is in the tab order at a time. Click by name rather than tabbing.
- Gutters measured from the window include the app pane's 8px inset and 1px border on phones; measure from the pane.
- The dashboard page scrolls inside the app pane, so a gadget low on the page is off screen for `page.mouse.click`: `scrollIntoViewIfNeeded()` first. The donut's ring is a stroked circle with an empty middle, so aim at the stroke, not the SVG's centre.
- The count's number also appears in `<n> created since`; take `.first()` of a `getByText`.
