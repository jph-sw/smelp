# Releases

A project admin plans the versions a project ships on its Releases tab. Releases are grouped as Unreleased, Released and Archived. Each one shows its start and release dates, and an unreleased one whose date has passed is marked Overdue. Members can read releases, and only admins can change them.

## Sub-features

- `release-create`: `New release` opens a dialog with Name, Description, Start date and Release date. A start date after the release date disables `Create release`.
- `release-overdue`: an unreleased release whose date is before the viewer's today reads `Due: <date> · Overdue` in red. A release with no date reads `No release date`.
- `release-mark-released`: `Mark released` in the row's menu moves the release to the Released group. An open release date becomes the viewer's today.
- `release-open-items`: when the release still has fix items that aren't completed or cancelled, `Mark released` (in the row's menu or on the release page) first opens a `Release <name>?` dialog. Its `Open work items` select offers `Leave them in <name>` or `Move them to <other unreleased release>`. Moving swaps those items' fix release, and each item's timeline logs the removal and the addition.
- `release-page`: each release name on the Releases tab links to `/<workspace>/projects/<KEY>/releases/<id>`. The page shows Status, Release date (with `· Overdue`), Story points (the fix items' total, cancelled ones left out), a `Release progress` progress bar by state group, a warning (`role=status`) listing items that aren't completed, and the fix items in a list.
- `release-notes`: `Release notes` on the release page opens a dialog with Markdown from `releases.notes`: the release's name, its date (`Released` or `Planned for`), its description, then `## Stories`, `## Bugs`, `## Tasks` and `## Other`, each line `- [KEY](url) title`. Only completed fix items are named. `Copy` copies it (toast `Release notes copied.`) and `Download` saves `release-notes-<name>.md`.
- `release-timeline`: the project timeline has a `Releases` row with a diamond marker on each unreleased or released release's date (filled once released), linked to its page, and a dashed line down the chart. Archived and undated releases aren't shown.
- `release-archive`: `Archive` moves a release to the Archived group, which only shows once it has one. `Mark unreleased` brings a released or archived one back.
- `release-edit`, `release-move`, `release-delete`: `Edit`, `Move up`, `Move down` and `Delete` in the same menu. A move keeps the release within its group. Deleting a release takes it off its work items, and each item's timeline reads `deleted the release <name>, taking it off this work item`.
- `release-on-item`: the item sidebar's Planning group has a `Fix release` picker, and on bugs an `Affects release` picker. Both take several releases. They show only once the project has a release, and leave archived releases out unless the item already has one. The New work item dialog has a `Fix release` picker too. Each change logs `added the fix release <name>` or `removed the affected release <name>` in the timeline.
- `release-filter`, `release-column`: the board and list have a `Filter by fix release` select (`All releases`, `No fix release`, each release). The list's `Columns` menu has a `Fix release` checkbox under Planning.
- `release-search`: `release:<name>`, `release:none` and `affects:<name>` in the header search.
- `release-mcp`: MCP tools `list_releases`, `create_release` and `update_release` (status `released` marks it released), `fixReleases`/`affectsReleases` by name on `get_work_item`, `create_work_item` and `update_work_item`, and a `release` filter on `list_work_items`. An unknown name fails with the project's release names.
- `release-feed`: marking a release released logs `release.released`; the workspace activity feed reads `<who> released <name> in <project>`.
- `release-import`: a Jira CSV's `Fix Version/s` and `Affects Version/s` (or `Fix versions`, `Affects versions`) columns become unreleased releases in each target project, set on the items. The import review lists them under `Jira versions to releases`.

## How to get to it (user POV)

- Open a project and pick the `Releases` tab, between `Modules` and `Timeline`. The URL is `/<workspace>/projects/<KEY>/releases`.
- Each release row has a `More for <name>` button that opens its menu. People who aren't project admins, and everyone on an archived project, get no `New release` button and no menus.

## Driving it with smelp-verify

Preconditions:

- The baseline seed. The seeded admin is a project admin of `VER`.
- `journeys/releases.mjs` proves `release-create`, `release-overdue`, `release-mark-released` and `release-archive`. Run it as is, or copy it.
- `journeys/release-page.mjs` proves `release-page`, `release-notes` (including Copy, with clipboard permission granted, and Download), `release-open-items` (moving to the next release) and `release-timeline`. It creates its own releases and three items each run.
- `journeys/release-integrations.mjs` proves `release-mcp` (over HTTP with an API token, like an MCP client), `release-feed`, `release-import` and the release events in `webhook-release`'s form. It names releases and the Jira project key per run, so it can run again.
- `journeys/item-releases.mjs` proves `release-on-item`, `release-filter`, `release-column`, `release-search` and `release-delete`. It sets VER-1's type back to task and clears its fix releases first, and adds a bug each run.

Actions:

- **Create.** Press `New release`, fill `Name` (textbox) and the `Release date` input in the `New release` dialog, then press `Create release`. The release shows in the `region` named `Unreleased <count>`.
- **Mark released.** Press `More for <name>`, then the `Mark released` menuitem. The release moves to the `region` named `Released <count>`.
- **Archive.** Press `More for <name>`, then the `Archive` menuitem. The `Archived <count>` region appears with it.
- **Proof.** Reload and read the groups again, then `page.request.post("/rpc/releases/find", { data: { json: { projectId } } })` for each release's `status` and `releaseDate`.

## Gotchas

- The release page's progress bar reads `aria-valuenow`, the percent of done items with cancelled ones left out. The open-items warning is a `status` region, not an `alert`.
- The timeline marker's accessible name is `<name>, due <date>` or `<name>, released <date>`.

- The sidebar pickers are comboboxes named `Fix release: <names>` or `Fix release: None`, so match them with `/^Fix release/`. The picker stays open after a pick (it is a multi select); press Escape to close it.
- The board's count reads `1 of <n> work items`, and journeys add items each run, so match it with a regex.

- Release names are unique per project, whatever their case, and journeys never reset the seed. Give every name a unique suffix, or a second run fails with a conflict toast.
- Each group region's accessible name includes its count, like `Released 1`, so match it with a regex such as `/^Released/`. `/^Released/` doesn't match `Unreleased`, but `/Released/` does.
- Overdue compares with the browser's local day, so a release date of today isn't overdue.
