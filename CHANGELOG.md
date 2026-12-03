# Changelog

Each release is a git tag. To upgrade, follow [Upgrade](README.md#upgrade) in the README.

## 0.23.0 (2026-12-03)

A features release: replies to comments, a project trash, sub-item progress and blocked markers on the board, signed-in browsers in account settings, and more search filters.

- **Replies:** reply to a comment, and the reply shows a quote of the comment it answers that links back to it. The author of the answered comment is told, even if they stopped watching the item, through a new "Replies to your comments" notification kind.
- **Trash:** deleting a work item moves it to its project's trash for 30 days, keeping its comments, links and files. Restore items from Project settings → Trash, or with Undo on the delete toast. Project admins can also delete an item for good from the trash right away.
- **Board and list:** board cards and list rows mark items blocked by an open item, and show sub-item progress like `1/2`.
- **Search:** filter by `cycle:` (a name, `current` or `none`), `module:`, and `created:` or `updated:` with a day like `>=2026-11-01`. Put a minus before a filter to exclude it, like `-label:bug`.
- **Descriptions:** a description edit that would overwrite someone else's newer change shows both versions, so you can save yours or keep theirs. Mentioning someone in a description notifies them.
- **Account:** account settings list your signed-in browsers, and you can sign any of them out, or all but this one.
- **Reports:** a project's triagers get an inbox notification, and optionally push or email, when a report reaches its triage queue. A burst of reports is one notification until they read it. Webhooks can send the new "Report received" event.
- **Toasts:** toasts stack behind the newest one and show their type with an icon.
- **MCP tools:** `add_comment` can reply to a comment, `get_work_item` and `list_activity` give each comment's id and what it replies to, and `search_work_items` takes the new filters.
- **Fixed:**
  - Two edits made to one item at the same moment both keep their changes.
  - A description being typed is saved on reload or browser Back.
  - Archived projects no longer send due reminders or appear in email digests.
  - Moving a work item keeps its due reminder and pending digest entries.
  - List titles get their own line on phones.
  - The timeline's Today marker no longer covers the date labels.

Upgrading runs 4 database changes automatically. Three add columns and indexes: deleted items, the browser a session signed in from, and which comment a reply answers. Each person's notification choices for comments are copied to the new reply kind. One rebuilds the notification table, keeping its rows, so a notification about a report doesn't need a work item. Back up first, as the README describes.

## 0.22.0 (2026-12-03)

A small features release: an item context menu and a watchers dropdown.

- **Context menu:** right-click a board card or list row, long-press it, or press Shift+F10 or the context-menu key to change its state, assignee, priority or labels, or copy its key, link or branch name. A read-only board or list offers only the copy actions.
- **Watchers:** the Watch control on an item page opens a dropdown that lists who watches the item, lets you add a project member as a watcher, and starts or stops your own watching.
- **Fixed:** clicking the X on the create work item dialog closes it at once instead of leaving an empty box for a moment.

Upgrading changes nothing in the database.

## 0.21.0 (2026-12-03)

A features release: live updates, saved views and grouping on the board, a command palette and keyboard editing, imports from GitHub, GitLab and Linear, more forges, outbound webhooks, two-factor and passkeys, scheduled backups, and a `smelp` command-line client.

- **Live updates:** the board, list and item pages refetch what teammates and agents change as it happens, including workspace member and project deletion changes.
- **Board and list:**
  - Save filters as personal or shared views, listed in the sidebar.
  - Group items by assignee, parent, priority or module, as collapsible swimlanes on the board and sections with counts in the list.
  - Board columns show point totals and an optional WIP limit per state.
  - Edit assignee, priority, due date and labels inline in the list, and select rows to change or delete them in bulk.
  - See modules and cycles on a timeline, and items on a calendar by due date.
- **Keyboard:** Cmd/Ctrl+K opens a command palette to jump anywhere and run actions. J/K move through list rows, board cards and, from an item page, to the next or previous item. S, A, P, L and I change state, assignee, priority and labels on an item, a list row or a board card.
- **Search:** searches cover descriptions and comments, show a snippet of where they matched, and take filters like `assignee:me`, `label:`, `state:` and `is:overdue`, with suggestions as you type.
- **Work items:** duplicate an item, move it to another project (its old key redirects), and start new items from per-project templates.
- **Reports:** people outside a project can send reports into a triage queue on its board, and a project admin can let signed-out visitors send them too.
- **Insights:** a project Insights page shows flow and workload from state history.
- **Projects:** pick a project lead and a default assignee for new items.
- **Forges:** a project can connect several GitHub repositories, and Gitea, Forgejo and GitLab repositories link branches, commits and pull or merge requests to items. Linked items move when a pull request opens or merges, and unlink when it stops mentioning them.
- **Import and export:** import a GitHub repository's issues, a GitLab project's issues or a Linear CSV export from the import settings. Export a project's items as CSV or JSON, as a zip of Markdown files, or the whole project as one JSON file.
- **Notifications:** choose per kind whether a notification reaches the inbox and email, get email as a daily or weekly digest, turn on browser push for mentions and assignments, and get a reminder the day before and the day an assigned item is due. A per-user calendar feed lists due dates and cycles.
- **Webhooks:** projects and workspaces send signed webhooks for work item events, with a delivery log, and can post to Slack, Discord, Mattermost or ntfy. Webhooks refuse private addresses unless `WEBHOOK_ALLOW_PRIVATE_ADDRESSES` is set.
- **Sign-in:** set up TOTP two-factor with recovery codes, sign in with a passkey, and configure several OIDC providers with `OIDC_PROVIDERS`, each with its own button.
- **Backups:** take backups on a schedule and keep the newest N, copy each to S3-compatible storage, and take or download one from the instance admin page.
- **CLI:** a `smelp` command-line client lists, creates, shows, starts and opens items, and signs in through the browser. Each GitHub release attaches its binaries and checksums.
- **MCP tools:** agents can create and update cycles, modules and labels, add and remove relations and links, read their inbox, an item's activity and attachments, and see an item's pull requests, branches and commits in `get_work_item`.
- **Fixed:**
  - An ended cycle keeps its velocity when its items change later.
  - Pull request activity, links and notifications name the forge they came from.
  - A full export keeps comments and links in the order they were added.
  - Tiny binary uploads keep their bytes and name.
  - A failed title save puts the old title back.
  - Project keys take only uppercase letters and digits, like `ABC` or `WEB2`.
  - Only the open project tab is marked as the current page.

Upgrading runs 22 database changes automatically. Most add tables and columns. Two rebuild a table, keeping its rows: GitHub repository connections, so a project can have several (each keeps its webhook address and secret), and intake reports. The new search index is filled from every existing item and comment, which can take a moment on a large instance. Existing linked branches, commits and pull requests are marked as coming from the forge of their repository's connection, or GitHub when it's gone. Back up first, as the README describes.

## 0.20.0 (2026-12-02)

A hardening release: smelp gets faster with large projects, safer to expose to the internet, easier to use with a keyboard and screen reader, and the image runs on arm64.

- **arm64 image:** the Docker image is published for `linux/arm64` as well as `linux/amd64`, so it runs natively on ARM servers and Raspberry Pis.
- **MCP tools:** agents can list a project's work items in backlog order, filtered by state, assignee, cycle or module, with `list_work_items`, and see who they can assign work to with `list_members`. Project searches filter and rank before the 50-item limit. Browser-based MCP clients can sign in with OAuth, also behind an HTTPS proxy.
- **Large projects:** the board, My work and comment threads load in pages. Long lists and board columns render only the rows near the screen, read-only comments render without a full editor each, and board results leave out descriptions.
- **Faster database:** SQLite runs in WAL mode, hot foreign key columns are indexed, and notifications and reordering read and write less.
- **Security:**
  - Sessions expire 30 days after sign-in, even when they're in use.
  - Cookie calls to the API need a CSRF header, which the web app sends.
  - Invite links work once, and only for the address they were sent to.
  - OAuth redirect addresses are allowlisted.
  - Rate limits key IPv6 clients by their /64 and cover token previews, invites, `/mcp` and uploads.
  - Every response sends `nosniff`, plus HSTS over HTTPS.
  - People who can't read a private resource get a 404.
  - OIDC endpoints must use https.
  - GitHub webhook signatures are checked before rate limiting.
- **Accessibility:** a keyboard user can move a board card to another column. Pages have main landmarks and an h1. Input borders and focus rings reach 3:1 contrast. Touch targets fit on phones.
- **Sidebar:** a collapsed sidebar stays collapsed after a reload, and tapping a link in the phone drawer closes it.
- **Fixed:**
  - Changes from the board, cycles and modules show right away on the item page and in My work.
  - A failed save rolls back only what it changed.
  - Try again reloads failed data, and unknown addresses show a not-found page.
  - The board shows all items when it opens on the current cycle but none is running.
  - Due dates and colors save as soon as you pick them.
  - Workspace members, guests and instance admins can open every project they can read.
  - Deleting a project deletes its activity, and deleting a workspace no longer fails.
  - Removing someone from a project or workspace clears them as assignee, watcher and module lead.
  - Mention notifications are sent for mentions added by an edit.
  - Members list in full-name order.
- **Migrations:** the migrator matches applied migrations by name, refuses to start if one was edited after it ran, and waits for a briefly held database lock instead of failing.

Upgrading runs three database changes automatically. They delete activity left behind by deleted projects, add indexes, and give a work item's state, parent and assignee foreign keys. The last rebuilds the work item table. Before it does, it moves an item whose state is missing to its project's default state, and clears a parent or assignee that no longer exists. Sessions started more than 30 days ago end, so those people sign in again. Back up first, as the README describes.

## 0.19.0 (2026-11-29)

Agents can see an epic's sub-items through MCP.

- **Sub-items over MCP:** `get_work_item` lists a work item's sub-items, with each one's key, title, type and state, in backlog order.

This release has no database changes.

## 0.18.0 (2026-11-29)

The work item sidebar is grouped and quieter.

- **Grouped properties:** the work item sidebar is split into Status, Planning, Organization and Development groups.
- **Quieter sidebar:** unset values are muted, and chevrons and secondary controls show only on hover or focus.
- **Footer:** authorship and delete move into a quiet footer at the bottom of the sidebar.

This release has no database changes.

## 0.17.0 (2026-11-29)

Cycles get drag-and-drop planning, the list view changes states in place, and states get colors by group.

- **Planner drag and drop:** drag a work item between the backlog and cycle panes of the cycle planner, or select several backlog items and add them to a cycle at once.
- **Planner velocity:** the cycle planner shows recent velocity beside the cycle's commitment.
- **Board on the current cycle:** a project admin can have the board open on the current cycle when no cycle is chosen. All cycles and Clear still show every work item.
- **State from the list:** in the List view, the State cell is a select for anyone who can write, on the project, cycle and module pages.
- **State colors:** new projects and Jira imports color each state by its group. States still on the old white default get their group's color, and colors you picked stay.
- **Deleting a state:** each work item moved by deleting a state gets a status entry in its timeline.
- **Denser lists:** list rows are shorter, with a divider between them and a tinted header.
- **Depth:** the sidebar and header form a darker frame, and the page sits on it as a raised pane. Board columns are sunk into the pane, and cards and list rows are raised above it.
- **Motion:** toasts, dialogs, popups and collapsibles fade and slide in and out, and buttons press slightly. Reduced motion keeps the fades only.
- **Fixed:** the item timeline names a deleted state by the name it had when it was deleted.

Upgrading runs two database changes automatically: they add the board-on-current-cycle setting to projects, and recolor states that still have the old white default. Existing projects keep their board as it was. Back up first, as the README describes.

## 0.16.0 (2026-11-28)

Cycles get a goal, a planner and a burn-up chart, and the backlog can be put in order by hand.

- **Cycle goal:** a cycle has a goal, a sentence or two on why it's worth doing. It shows on the cycle page, and you can edit it there.
- **Cycle planner:** a cycle page has a backlog pane and a cycle pane, so you can plan a cycle by moving items into it, and it can suggest a plan from the backlog.
- **Burn-up chart:** the cycle page draws how much work was committed and how much is done over the days of the cycle.
- **Velocity:** the Cycles tab shows each cycle's velocity in story points, from the cycles that are already over.
- **Frozen cycles:** a completed cycle keeps its commitment and result, frozen the first time it's read with items in it. Later changes to its items or estimates don't rewrite it, or the velocity planned from it.
- **Backlog order:** work items list in backlog order, and can be reordered by dragging a board card or from a row's Move menu, which has Move to top and one-step moves. The order is one across all states of a project.
- **Current cycle on the board:** the board can be filtered to the current cycle.
- **Module points:** a module's page totals its work items' story points.
- **Labels in lists:** module and cycle lists show each item's label chips.
- **MCP tools:** agents can set and list a work item's labels, and reorder work items with `update_work_item`.

Upgrading runs three database changes automatically: they add a goal to cycles, a backlog order to work items and a table that holds the frozen results of completed cycles. Existing cycles start with no goal. Existing work items keep the order the board showed them in, most recently changed first. Completed cycles with items are frozen the first time they're read. Back up first, as the README describes.

## 0.15.0 (2026-11-28)

Work items get labels and story point estimates, and creating them takes fewer steps.

- **Labels:** each project has its own labels, which admins create, rename, recolor and delete in project settings. Members set them on an item's Labels property. Board cards and list rows show them, and the board has a Label filter that is kept in the URL. A Jira import now creates real labels instead of a `Labels:` line in the description.
- **Estimates:** a work item can have an estimate in story points, any number from 0 to 1000. Board cards show it as a badge, and a cycle page totals its points and how many are done, leaving out cancelled items. A Jira import reads the Story Points column, and the MCP tools read and set estimates.
- **Create in place:** board columns have a + button, and cycle and module pages have a New work item button, so a new item starts in that state, cycle or module. The dialog names where the item will land.
- **Create another:** Ctrl or Cmd+Enter in the description creates the item. With Create another on, the dialog stays open, clears the text, keeps type, priority and assignee, and puts focus back in the title. The success toast has an Open action.
- **Assign to me:** a link next to the assignee picker, on the item page and in the create dialog, assigns the item to you in one click.
- **Keyboard shortcuts:** press C to create a work item in the project on screen, and ? to list every shortcut. On a Mac, the sidebar toggle is now Command+B only.
- **Sorting on phones:** the list view has a sort menu and a reverse button on small screens, and shows each item's due date, in red when it's overdue.
- **Fixed:** a workspace member reading a public project they aren't in can open its work items, instead of getting Access denied. They're offered Join project instead of a comment box the server would refuse.
- **Fixed:** text typed while Create another saves is kept.
- **Fixed:** Escape in the description editor closes the New work item dialog.
- **Fixed:** choosing Link in the rich-text editor focuses the link field.

Upgrading runs two database changes automatically: they add an estimate to work items and tables for labels. Existing items start with no estimate and no labels. Back up first, as the README describes.

## 0.14.0 (2026-11-18)

Work items link to each other, notifications open at their comment, and unsent text is kept.

- **Work item key links:** a key like `SMELP-12` in a comment or description shows as a link to that item, with its state beside it and its title and state on hover. Only items you can read are linked, and the saved text doesn't change.
- **Comment links:** inbox rows and notification emails open the work item at the comment they're about, and highlight it. Each comment has a Copy link button that does the same.
- **Sortable list:** the list view is now a table with Priority and Due columns. Click a column header to sort, again to reverse, and a third time to return to the default order. The sort is kept in the URL, so a shared link shows the same order. Cycle and module pages get the new columns, but not sorting, and phones keep the compact list.
- **Collapsible board columns:** a board column can collapse to a narrow strip with its name and count, and cards can still be dropped on it. The choice is saved per project in each browser.
- **Recent items in search:** the header search opens on focus and lists the work items you opened last. The list is kept in each browser.
- **Copy menu:** a menu next to the key on the item page copies the item's key, link or a branch name like `smelp-12-copy-item-key`.
- **Comment drafts:** text typed into the comment box survives leaving the page and reloading, until the comment is posted. Drafts are kept in each browser.
- **New work item drafts:** closing the New work item dialog keeps what you typed until the tab reloads, and a Discard draft button empties the form.
- **Fixed:** the Work Items breadcrumb on an item page returns to the board with the filters and view you had.
- **Fixed:** a notification keeps pointing at the comment it's about, instead of moving to a newer one.
- **Fixed:** Ctrl or Cmd click on a link in read-only rich text opens one tab, not two.

There are no database changes in this release. Back up before upgrading anyway, as the README describes.

## 0.13.0 (2026-11-18)

Work items get a priority, a due date and watchers.

- **Priority:** each work item has a priority: none, low, medium, high or urgent. It shows on the item page, board cards and list rows, can be set when creating an item, and the board can be filtered by it. Jira imports map Jira priorities onto it.
- **Due dates:** a work item can have a due date. The item page and the board card say "Overdue" once it has passed and the item isn't completed or cancelled, and the board can be filtered to overdue items or items due this week. Jira imports bring in the Due date column.
- **Watching:** a Watch toggle on the item page, with the watcher count, lets you follow an item without commenting, or stop following it. Watchers hear about new comments and state changes, and the inbox now says when an item changed state. Creating an item, being assigned to it or commenting on it makes you a watcher, as before.
- **MCP tools:** agents can read and set a work item's priority and due date.
- **Theme:** the account menu lets you pick System, Light or Dark. The choice is saved in each browser.
- **Image previews:** PNG, JPEG and WebP attachments show a thumbnail, and clicking one opens the full image.
- **Parent search:** the Parent field on a work item lets you search by key or title instead of scrolling a list.
- **Fixed:** the sidebar keeps the project highlighted while you're on one of its work items.
- **Fixed:** confirm dialogs, like removing a member or deleting a project, stay open with a busy button until their action finishes, instead of closing at once.

Upgrading runs three database changes automatically: they add a priority and a due date to work items and a table for watchers. Existing items start with no priority and no due date, and each item's creator, assignee and commenters become its watchers, so everyone who was notified before still is. Back up first, as the README describes.

## 0.12.0 (2026-11-17)

AI agents sign in to smelp through the browser, with no token to copy.

- **MCP sign-in:** an MCP client like Claude Code or Cursor needs only your smelp address with `/mcp` added. The first time it connects, it opens a browser, where you sign in and allow it to work as you. Each agent you allow shows on your account page under API tokens, marked "Signed in through OAuth", and revoking it signs the agent out right away. Its access lasts an hour at a time and renews by itself while the grant stands. API tokens work as before. Behind a reverse proxy that handles HTTPS, set `APP_URL`, or agents are sent to `http://` addresses.
- **MCP tools:** agents can create workspaces and projects too, with the same checks as the web app.
- **Development in the sidebar:** a work item's GitHub branches, commits and pull requests now show in the right sidebar, under its properties.
- **Fixed:** the window no longer scrolls on a long work item page, which moved the header and sidebar off screen. Only the item's panes scroll.
- **Fixed:** a work item's description uses the full width of its column instead of stopping at about 65 characters per line.
- **Fixed:** creating a project with a key that's taken now says the key is taken, instead of the name.

Upgrading runs one database change automatically, which adds the tables for MCP sign-in. Existing data and API tokens aren't touched. Back up first, as the README describes.

## 0.11.0 (2026-11-17)

Work items show the GitHub branches, commits and pull requests that mention them.

- **GitHub:** a project admin can connect one GitHub repository under the project's settings, then GitHub. smelp shows a webhook address and a secret to add to the repository on GitHub. The secret is shown once, and can be regenerated. After that, any branch, commit or pull request that mentions a work item's key, like `SMELP-12`, shows in a new Development section on that item, and each pull request shows whether it's open, merged or closed. The activity log notes when a pull request is linked and when it merges, under the GitHub user's name. Keys of other projects are ignored, and so are deliveries for archived projects. The address refuses deliveries with a wrong signature, over 1 MB, or too many at once.
- **Activity filter and sort:** a work item's activity can show everything, only comments or only history, newest or oldest first. Newest first is the default, and your choice is remembered in this browser.
- **Fixed:** when the migrations folder is missing, startup now says which path it expected instead of failing with a bare ENOENT error.

Not included yet: moving a work item's state when its pull request merges, and removing a link when a pull request stops mentioning a key.

Upgrading runs one database change automatically, which adds the GitHub tables. Existing data isn't touched. Back up first, as the README describes.

## 0.10.0 (2026-11-16)

Work item types, and comments written and shown as rich text.

- **Work item types:** every work item is a task, bug, story or epic. Its icon shows on board cards, list rows and the work item page, where Type is the first property. Pick it in the New work item dialog, and filter the board by it. Type changes show in the activity feed. New work items are tasks unless you pick another type. AI agents can set it through the MCP server too.
- **Jira import:** Bug, Story, User Story and Epic become their type, and anything else becomes a task. Types that don't map directly, like Improvement or Sub-task, are still noted in the description.
- **Rich-text comments:** comments are written in the same editor as descriptions, and show formatted. `@` picks a person, `/` opens the formatting commands, and Ctrl or Cmd+Enter posts. Links are clickable, and pasted images are attached to the work item. Comments are still stored as Markdown, so an old comment with a stray `*` or `_` may now show as formatting. Comment emails show the Markdown as written.
- **Quieter comments:** each comment is a card, with the reaction button next to edit and delete. Reactions only show once someone has reacted, and "Attach files" only shows while you edit your own comment.
- **Account settings:** the account page is as wide as the other settings pages, with each section's title and description beside its controls.
- **Fixed:** picking List in the project view toggle left Board highlighted too.

Upgrading runs one database change automatically, which sets every existing work item's type. Items whose type isn't one of the four become tasks. Back up first, as the README describes.

## 0.9.0 (2026-11-16)

Public workspaces, so people without an account can follow along.

- **Public instance:** an instance admin can turn on "Public instance" at `/ceo`. It's off by default. Sign-up stays as it is.
- **Public workspaces:** once the instance is public, a workspace admin can turn on "Public workspace" in the workspace settings. Anyone can then read the workspace's public projects without an account: the board, the list, work items with their comments, reactions and attachments, cycles and modules. Private projects stay hidden. The settings card lists the projects that become readable before you turn it on. New projects are public by default, so check the list.
- **Read only for outsiders:** visitors, and signed-in people who aren't members, can't edit, comment or react. They never see email addresses, the activity feed, search, "My work" or settings. The header says "Public · read only" and offers "Sign in". The home page lists the public workspaces, and the sign-in page links to them.
- **Back where you were:** signing in from a page that needs it returns you to that page. This doesn't work yet for single sign-on or sign-up.
- **Fixed:** someone without an account could tell which work items exist from the answer the upload address gave.

Upgrading runs one database change automatically, which adds the public switches. Back up first, as the README describes.

## 0.8.0 (2026-11-16)

Formatted descriptions, and AI agents that can work in smelp as you.

- **Rich-text descriptions:** work item descriptions are edited as formatted text, in place. Typing "/" opens commands for headings, lists, checklists, quotes, code blocks, tables, links and images. Markdown shortcuts like `# ` and `- ` work too. Images can be pasted, dropped or picked, and are attached to the work item. Descriptions are still stored as Markdown. An old description is tidied once when it's next saved: `*` list markers become `-`, and characters like `[` and `*` are escaped.
- **API tokens:** under API tokens on your account page, you can make a token for scripts and agents, with 30 days, 90 days, 1 year or no expiry. It's shown once. It acts as you, with the same access, sent as `Authorization: Bearer <token>`. Tokens can't change your password, linked accounts or tokens, or do instance administration. Revoking one cuts it off right away. Changing your password doesn't revoke tokens.
- **MCP server:** AI agents like Claude Code and Cursor, or any other MCP client, can connect to `/mcp` with an API token. They can search, read, create and update work items, and comment. The account page shows the address, and the README shows how to connect. Set `APP_URL` so the links agents get use your public address.

Upgrading runs one database change automatically, which adds API tokens. Back up first, as the README describes. A browser tab left open across the upgrade may show errors until it's reloaded.

## 0.7.0 (2026-11-15)

Board backgrounds, and a published image, so installing smelp needs only its compose file.

- **Board backgrounds:** project admins can set an image behind a project's board, under Board background in the project settings. It shows faintly behind the columns, below the filter bar. PNG, JPEG and WebP work. The browser shrinks a large photo to fit 1920 by 1080 and the 1 MB limit. Anyone who can see the project sees its background.
- **Published image:** each release is now published at `ghcr.io/jph-sw/smelp`, tagged with its version, like `0.7.0`, and `latest`. Installing needs only `compose.yaml` and a `.env` with `SMELP_VERSION`, with no clone. `SMELP_VERSION` picks the version to run. Building from source with `docker compose up -d --build` still works.
- **nginx guide:** the README's reverse proxy guide uses nginx instead of Caddy.

Upgrading runs one database change automatically, which adds board backgrounds. Back up first, as the README describes.

To upgrade from 0.6.0, keep using your checkout this once: `git fetch --tags`, `git checkout v0.7.0`, then `docker compose up -d --build`. To switch to the published image instead, add `SMELP_VERSION=0.7.0` to `.env` after the checkout, and run `docker compose pull` and `docker compose up -d`. Your data stays in the same `smelp-data` volume either way. From 0.7.0 on, upgrade as the README describes, by downloading the new version's `compose.yaml`.

## 0.6.0 (2026-11-15)

A first design round, search and the inbox in the top bar, and assignee pickers you can search.

- **Design:** a dense, quiet look with a neutral palette, 28 px controls and 13 px text, in light and dark mode. The work item page's side panel is compact rows, and board cards are white with a hairline border. Admins can see every component in its states at `/ceo/ui`.
- **Search in the top bar:** a search bar in the middle of the top bar finds work items across the workspace from every page. Press `/` to jump to it, on keyboard layouts where `/` needs Shift too. The separate Search page is gone.
- **Inbox in the top bar:** the inbox moved from the sidebar into a menu next to your profile button, with the unread count on it.
- **Activity in settings:** the workspace activity feed moved from the sidebar into Workspace Settings, next to Members.
- **Assignee pickers you can search:** picking an assignee on a work item, in the New work item dialog and in the board and list filter now lets you search by name, full name or email, and shows profile pictures. You're listed first. On phones the list opens as a sheet.
- **Better filters on the board and list:** the assignee filter takes several people at once, with Unassigned as one of the choices, like "me and Unassigned". Filters that narrow the view are highlighted, and a count shows how many work items match, like "5 of 27 work items". Links with a single assignee from earlier versions still work.

There are no database changes in this release. Back up before upgrading anyway, as the README describes.

## 0.5.0 (2026-11-13)

Sign in with your own identity provider, confirm email addresses, use smelp on a phone, and a new set of components underneath.

- **Sign-in with OpenID Connect:** one provider, like Google, GitLab, Authentik or Keycloak, next to passwords. Set `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` and `APP_URL` (and optionally `OIDC_BUTTON_LABEL`), and the sign-in and sign-up pages show a button. An existing account links the provider itself, under Account, Single sign-on; nothing is ever linked by email. A sign-in with no linked account makes a new one only on first run, with public sign-up open, or through an invite, and only from a verified email no account uses. Accounts made this way can set a password later. See the README.
- **Email verification:** when public sign-up is open and email is set up, new accounts get a link to confirm their address, and can't create workspaces until they do. Accounts from invites, the first account and every existing account count as confirmed. Admins see unconfirmed accounts at `/ceo` and can confirm them by hand.
- **Phones:** everything you tap is at least 44 px on touch screens, text fields don't zoom in on iOS, dialogs fit the screen, and the board scrolls column by column. Each card has a Move to menu for changing its state on a phone.
- **New components:** the interface moved from shadcn/ui to [ui-sdk](https://ui-sdk.dev), with its plain default look for now. The design comes next. Mentions in comments use ui-sdk's Trigger Menu.

Upgrading runs two database changes automatically: one for email verification and one for provider sign-ins. Back up first, as the README describes.

## 0.4.0 (2026-11-12)

Plan time-boxed work, group it into features, and bring your projects across from Jira.

- **Cycles:** time-boxed iterations per project, with a start and end date. The Cycles tab groups them as current, upcoming and completed, with progress for each. Put a work item in a cycle from its side panel, filter the board and list by cycle, and move a cycle's unfinished items to another cycle in one step. Cycles in one project can't overlap. Project admins create and edit cycles; members put items in them.
- **Modules:** named groups of work items for a feature or epic, with an optional lead and target date, and progress. A work item is in at most one module. Filter the board and list by module. Project admins create and edit modules; members put items in them.
- **Import from Jira:** workspace admins can upload a Jira CSV export under workspace settings. A dry run shows the projects, how Jira statuses map to states and how Jira users match people here, and you can change the mapping before anything is saved. Work items keep their Jira numbers, sub-tasks become sub-items, issue links become relations, and comments come across. Attachments and sprints don't. The import is all or nothing, imported projects are private by default, and the same Jira project can't be imported twice.

Upgrading runs three database changes automatically: tables for cycles, modules and imported Jira projects, plus a cycle and a module column on work items. Back up first, as the README describes.

## 0.3.0 (2026-11-12)

Work items connect to each other and to people: they nest, point at each other, carry files and links, and tell you when something needs you.

- **Sub-items:** break a work item into children in the same project. The parent lists them with a progress bar, and a child shows its parent in the breadcrumb and the side panel. Deleting a parent keeps its children as top-level items.
- **Relations:** mark a work item as blocking, related to or a duplicate of another, in any project of the workspace. Each relation shows on both items, and two items can have one relation between them.
- **Links:** attach web links with an optional title to a work item. Only `http` and `https` links are accepted.
- **Attached files:** attach files to work items and comments, up to 25 MB each (`MAX_ATTACHMENT_MB`). They're stored in an `attachments` folder next to the database, on the data volume in Docker (`ATTACHMENTS_PATH` to move it). Backups now save the files in a `.attachments` folder beside the backup, and restore brings them back.
- **Mentions and inbox:** type `@` in a comment to mention a project member. An Inbox page, with an unread count in the sidebar, lists items you're assigned to, mentioned in, or that get a comment after you created, were assigned or commented on them. One entry per item, marked read when you open it.
- **Notification email:** off by default. Each person can turn it on in their account settings when the install has email set up. It sends at most 20 a person per hour.
- **Reactions:** react to comments with 👍 ❤️ 😄 🎉 😕 👀. Guests can react, as they can comment.

Upgrading runs five database changes automatically: tables for links, relations, reactions, notifications and attached files, and a column for the email setting. Back up first, as the README describes. If you keep backups elsewhere, copy each one's `.attachments` folder with it from now on.

## 0.2.0 (2026-11-11)

Smoother daily use: find anything across the workspace, put finished projects away and see what changed.

- **Search:** a Search page in the sidebar finds work items by title or key across every project you're in. Each project also has a List view beside its board, using the same filters.
- **Archiving projects:** project admins can archive a finished project. It becomes read-only, is hidden from the sidebar, the home page and "My work", and is listed under "Archived" on the projects page. Unarchiving brings it back.
- **Activity:** an Activity page shows what changed in the workspace, newest first and grouped by day. It covers work items, comments, projects, states and members, and only shows what you're allowed to see.
- **Comments:** authors can edit their own comments, and edited comments say so next to their time. Admins can't edit other people's comments.
- **Assignee when creating:** the new work item dialog has an assignee picker.
- **Fixed:** adding or removing a project member was logged as someone joining or leaving the workspace.

Upgrading runs three database changes automatically: a column for comment edits, two for archiving, and an index for the activity page. Back up first, as the README describes.

## 0.1.0 (2026-11-11)

The first release: a small team can install smelp with Docker and track its work in it.

- **Work:** workspaces and projects with guest, member and admin roles. Each project has a board with its own states and drag and drop. Work items have assignees, comments and an activity timeline. "My work" is on the home page, and boards have search and filters.
- **Accounts:** the first account becomes the instance admin. Sign-up is closed after that, and people join through invite links that expire. Users can change their password, name and photo.
- **No mail server needed:** admins create password reset links at `/ceo`, and a server command covers a locked-out admin. Email over any SMTP server is optional.
- **Running it:** a Docker image and Compose file, a backup command that's safe while smelp runs, and restore. `/api/status` checks the database for Docker's health check. Logs show real failures and leave out routine errors.
- **Version:** the running version shows at `/ceo` and in the log when smelp starts.

The image isn't published to a registry. Build it from source as the README describes.
