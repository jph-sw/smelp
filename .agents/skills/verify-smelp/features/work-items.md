# Work items

A member creates a work item in a project, sees it as a card in its state's column on the board, opens it to edit its title, description and fields, and moves it between states. Every item has a type (Task, Bug, Story or Epic), shown as a colored icon before its key. An item can also carry a priority (None, Low, Medium, High or Urgent), and any priority but None shows as an icon on its card and list row.

## Sub-features

- `item-create`: the sidebar `New work item` dialog creates an item in the current project.
- `item-create-in`: a column's `Add work item to <State>` button, and `New work item` on a cycle or module page, open the same dialog with that destination. The item starts in that state, cycle or module.
- `item-open`: a board card opens the detail page at `/<workspace>/browse/<KEY>`.
- `item-edit`: title and description edit in place on the detail page. The description is a rich-text editor (Tiptap), stored as Markdown, with a `/` command menu and image uploads.
- `item-state`: the `State` combobox moves the item to another column.
- `item-type`: the `Type` select in the dialog (default Task) and on the detail page sets the type. Cards, list rows and the detail header show its icon, the board's `Filter by type` select narrows to one type, and a change is logged as `changed the type to <Type>`.
- `item-priority`: the `Priority` select in the dialog (default None) and on the detail page sets the priority. Cards show its icon next to the assignee. List rows show the icon and label in the `Priority` column, or the icon before the title below the `sm` breakpoint. All of these appear only when it isn't None. The board's `Filter by priority` select narrows to one priority, and a change is logged as `changed the priority to <Priority>`.
- `item-sub-item-progress`: a card or list row for an item with sub-items shows how many are done as `<done>/<total>`, titled `<done> of <total> sub-items done`. Cancelled counts as done and deleted sub-items don't count. Finishing a sub-item updates the count without a reload.
- `item-estimate`: the `Estimate` field on the detail page holds story points, any number from 0 to 1000. Enter or blur saves it, empty clears it, and a value out of range goes back to the saved one. Cards show `5 pts` when it is set, and a cycle page's legend reads `16 points, 3 done` once any item in the cycle has an estimate.
- `item-delete`: `Delete work item` moves it to the project's trash. The toast `Moved <KEY> to the trash.` has an `Undo` button, and bulk delete from the List view's selection bar does the same for several items.
- `item-restore`: Project settings → `Trash` (`/<workspace>/settings/projects/<PROJECT>/trash`) lists deleted items for anyone who can edit the project, each with `Restore <KEY>`. A restored item comes back with its comments, links, files, labels and relations. Items left there for 30 days are deleted for good. Project admins also get `Delete for good <KEY>`, which asks to confirm and then removes the item and its files at once.
- `board-group`: the board's `Group by` select (`No grouping`, or by assignee, parent, priority or module) splits the board into a collapsible swimlane per group (`region "<group>"`, toggled by `Collapse <group>`), and the List view into a section per group with its count. Lanes hold the groups with items plus the empty one (`Unassigned`, `No parent`, `No module`, priority `None`). The URL keeps `group=<field>`. Dragging a card into another lane sets that field.

## How to get to it (user POV)

- Press `New work item` at the top of the sidebar, from any workspace page.
- Hover a board column and press its `+`, or press `New work item` on a cycle or module page. People who can't write don't get these buttons, and a collapsed column has no `+`.
- Press a card (`<Type> <KEY> <title>`) on a project board (`/<workspace>/projects/<PROJECT>`), or a row on the List view (`?view=list`), whose link is named by the title alone.
- Open a search result (see [search.md](./search.md)).
- Drag a card to another column. This is a second way to change state.
- Press a card's `Move <KEY> to another state` menu and pick a state. Touch screens always show it. Elsewhere it stays hidden until it has keyboard focus (Tab past the card), so keyboard users can move cards without dragging.

## Driving it with smelp-verify

Preconditions:

- The baseline seed. The board at `/verify_team/projects/VER` shows `Backlog`, `Todo`, `In Progress` and `Done`, with `VER-1 Seeded work item` in Backlog.
- `journeys/create-work-item.mjs` proves `item-create` and `item-open` end to end. Run it as is, or copy it.
- `journeys/issue-types.mjs` proves `item-type`: a Bug from the dialog, its icon on the board and list, the change to Story on the detail page across a reload, both activity lines, and the board filtered by Bug.
- `journeys/issue-priority.mjs` proves `item-priority`: None by default in the dialog and Low picked there, High set on the detail page across a reload, its icon on the board card and list row, the board filtered by High (across a reload), both activity lines, and the stored row. It is safe to rerun on the same instance.
- `journeys/board-move-refresh.mjs` proves a board move reaches pages opened afterwards: VER-1 assigned to vera, moved to In Progress from its card menu, then its page and My work read In Progress, with the move in its activity, while their refetches are held back. It moves VER-1, so run it on a fresh instance.
- `journeys/board-grouping.mjs` proves `board-group`: lanes `vera` and `Unassigned`, a card dragged with the mouse from Unassigned into vera's Todo column (stored assignee checked), the grouping across a reload, the card menu moving the state inside its lane, a lane collapsed, and the list's section headers. It is safe to rerun on the same instance.
- `journeys/sub-item-progress.mjs` proves `item-sub-item-progress`: an epic with two sub-items (set up through the API) shows `0/2` on its card, finishing one from its card menu turns it into `1/2` without a reload, and the list row shows `1/2` on desktop and phone widths. It creates new items, so it is safe to rerun.
- `journeys/edit-description.mjs` proves the description editor: `/` commands in the dialog and on the item page, blur and Ctrl+Enter saves, Escape, image and file uploads (picked, pasted, refused, saved after an upload in flight), `/link`, a hostile stored description, and a read-only guest.

Steps:

- **Open board.** `page.goto("/verify_team/projects/VER")`, then wait for `getByRole("heading", { name: "Verification" })`. You see the columns, with counts next to their names.
- **Open dialog.** `getByRole("button", { name: "New work item" }).click()`. `getByRole("dialog", { name: "New work item" })` appears with the text `In Verification`, the `Title` and `Description` textboxes, the `Type`, `Priority` and `Assignee` comboboxes, and `Create work item`.
- **Create.** Fill `getByRole("textbox", { name: "Title" })` inside the dialog, then press `Create work item`. The dialog closes, a toast says `Work item "<title>" created.`, and the card `getByRole("button", { name: /^Task VER-\d+ <title>$/ })` appears at the top of Backlog.
- **Create in a column.** `getByRole("button", { name: "Add work item to In Progress" }).click()`. The dialog reads `In Verification · State: In Progress`, and the new item is stored in that state.
- **Create in a cycle or module.** On the cycle or module page use `getByRole("main").getByRole("button", { name: "New work item" })`, because the sidebar has a button with the same name. The dialog reads `In Verification · Cycle: <name>` or `In Verification · Module: <name>`. The item appears in the page's list in the default state, and its timeline logs the cycle or module.
- **Create several.** Turn on `switch "Create another"` in the dialog. Enter in `Title` or Ctrl/Cmd+Enter in `Description` creates the item, and the dialog stays open with an empty title and description, the same type, priority and assignee, and focus on `Title`. The toggle stays on until the page reloads.
- **Open from the toast.** The success toast has `button "Open"`, which closes the dialog and goes to the item. F6 moves focus to the newest toast, even with the dialog open, and Tab reaches `Open`.
- **Open.** Press the card. The detail page shows `navigation "breadcrumb"` with `Work Items › VER-n`, `textbox "Title"` holding the title, and `region "Activity"` with `vera created this work item`.
- **Edit title.** Fill `textbox "Title"` and blur it (press Tab). Reload, and `inputValue()` returns the new title.
- **Edit description.** On the detail page the description is always an editor, `textbox "Description"` (a contenteditable, not a `<textarea>`), with the hint `Type / for commands` under it. Click into it and type `/` after a space or at a line start to open `listbox "Commands"`, with options `Heading 1`-`Heading 3`, `Bulleted list`, `Numbered list`, `Checklist`, `Quote`, `Code block`, `Divider`, `Table`, `Link` and `Image`. Arrow keys and Enter or a click choose one. Escape closes only the menu. Leaving the field or Ctrl+Enter saves when something changed, and Escape outside the menu goes back to the saved text. `Link` opens `textbox "Link address"` at the caret: Enter with an address links the selected text or inserts the address, an unsafe address shows `Enter a web or email address.` under it, and Escape, an empty Enter or leaving it changes nothing. `Image` opens a file picker. Pasting or dropping a file uploads it: images show faded until the upload lands, other files go in as a link. The create dialog has the same editor without `Image`, and pasting a file there shows `Images can be added once the work item is created.`
- **Set and change type.** In the dialog, `dialog.getByRole("combobox", { name: "Type" })` reads `Task`. Click it and pick `getByRole("option", { name: "Bug" })`. The new card holds `getByRole("img", { name: "Bug" })` before its key. On the detail page use `getByRole("combobox", { name: "Type", exact: true })` and pick `Story`. `region "Activity"` gains `changed the type to Story`, the workspace feed at `/verify_team/settings/workspace/activity` reads `changed the type of VER-n to Story`, and `smelp-verify sql "select id, type from issue"` stores `story`.
- **Filter by type.** On the board, `getByRole("combobox", { name: "Filter by type" })`, then `option "Bug"`. The URL gains `type=bug`, only cards with a `Bug` icon stay, and `Clear` appears.
- **Set priority.** In the dialog, `dialog.getByRole("combobox", { name: "Priority", exact: true })` reads `None`. On the detail page use `getByRole("combobox", { name: "Priority", exact: true })` and pick `option "High"`. `region "Activity"` gains `changed the priority to High`, the workspace feed reads `changed the priority of VER-n to High`, and the card holds `getByRole("img", { name: "High priority" })`.
- **Filter by priority.** On the board, `getByRole("combobox", { name: "Filter by priority" })`, then `option "High"`. The URL gains `priority=high` and only cards with a `High priority` icon stay. `option "None"` shows the items with no priority.
- **Estimate.** On the detail page fill `getByRole("spinbutton", { name: "Estimate" })` and press Enter. `region "Activity"` gains `set the estimate to 5 points`, then `changed the estimate from 5 to 8 points` and `removed the estimate`. The card holds the text `5 pts`. On the cycle page the legend under the bar reads `<total> points, <done> done`, where done counts items in a `completed`-group state and cancelled items count toward neither. `smelp-verify sql "select id, estimate from issue"` stores the number.
- **Change state.** `getByRole("combobox", { name: "State" }).click()`, then `getByRole("option", { name: "In Progress" }).click()`. The combobox reads `In Progress`. Back on the board, the card is in the `In Progress` column and the counts have changed.
- **Delete.** Press `getByRole("button", { name: "Delete work item" })` and confirm in the dialog that opens. You're back on the board, the card is gone, and `smelp-verify sql "select id, deletedAt from issue"` shows a `deletedAt`.
- **Restore.** Open `link "Trash"` in the project settings nav, then press `button "Restore <KEY>"`. The toast reads `Restored <KEY>.`, the list reads `The trash is empty. Deleted work items show up here.`, and the item's page shows its comments and attachments again. Toasts don't appear in screenshots, so check them with `aria`.
- **Delete for good.** As a project admin, press `button "Delete for good <KEY>"` in the trash, then `Delete for good` in the `alertdialog`. The toast reads `Deleted <KEY> for good.`, the row is gone, and the file under the run's `ATTACHMENTS_PATH` (`runs/<id>/data/attachments`) is removed. The upload response has no `storageKey`, so diff the folder's listing around the upload to find the file.
- **Proof.** Screenshots of the board before and after, `aria("board", page.getByRole("main"))`, and the stored row read back: `page.request.post("/rpc/issues/search", { data: { json: { workspaceId: "verify_team", query: title } } })`, or `smelp-verify sql "select id, title, state from issue where title = '<title>'"`. The `state` column holds a state id, not a name. Join it to `state` to get the name.

## Gotchas

- The `Description` field is a contenteditable rich-text editor. Read what's shown with `innerText()` or roles inside it (`heading`, `checkbox "Not done"`, `table`, `link`), and the stored Markdown with the `issue/find` RPC. `fill()` works on it, but use `page.keyboard.type` to open the `/` menu.
- ProseMirror reads a click's caret a moment after mouseup. Wait about 50ms after clicking into the editor before pressing keys, or the keys land where the caret was.
- Tiptap wraps tables in `div.tableWrapper`, and keeps an empty paragraph after a final table or code block. Click `.tableWrapper + p` to type below a table.
- A read-only member isn't enough to see a project: a workspace member who isn't on the project gets `Access denied`. Add them as a project `guest` (`projectMembers/add`) to get the read-only view, where the description is a `group "Description"` with disabled checkboxes.
- To prove a save waits for an upload, hold the upload with `page.route("**/api/attachments?*", ...)` and count `/rpc/issue/update` requests.
- The board is newest-first by design, so new cards go on top of their column.
- A card's accessible name is `<Type> <KEY> <title>`, such as `Task VER-2 Fix login`, because the type icon is labeled. With a priority other than None it gains the priority icon's name after the key: `Task VER-2 High priority Fix login`. Its `innerText()` has only the key and title, with a newline between them.
- On the detail page, `combobox "Type"` also matches `combobox "Relation type"`. Pass `exact: true`.
- Dragging uses dnd-kit with pointer sensors, and Playwright's `dragTo` is flaky with it. Prove state changes through the `State` combobox. If you prove dragging, use `page.mouse` down, move in steps, up, and say which path you proved.
- The delete confirmation hasn't been driven yet. Snapshot first and update this file with the real names.
