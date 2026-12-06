# Automation rules

A project admin builds rules on the project's Automation settings page: when something happens to a work item (the trigger), if the item matches a search (optional), do one or more things to it (actions). Rules run in the background right after the change that starts them, and what they change shows in the timeline as `Automation: <rule name>`. Each rule card shows an Enabled switch, a sentence describing the rule, its last run's time and outcome, and a run log. A rule that names a state, label, cycle, module, webhook or person that's gone shows as `Broken`, says what's missing, and is skipped instead of run. Rules can also react to sub-items and blockers, act on an item's parent, sub-items or the items it blocks, run on a schedule or around a due date (hours in the server's time zone), notify people and send an item to a webhook.

## Sub-features

- `automation-build`: the editor's three steps, When (trigger and its options), If (a search with filter suggestions and highlighted tokens) and Then (actions, several allowed).
- `automation-starting-points`: "Assign on state change", "Label urgent bugs", "Comment when moved to Done", "Complete the parent when all sub-items are done" and "Start the parent when a sub-item starts" fill the editor; `Blank rule` starts empty.
- `automation-relations`: triggers "A sub-item changes state" and "A blocking item is done", the four `Only when` checkboxes in the If step (sub-items done or started, blocked or not), and `combobox "Which items step N changes"` on every action (This item, Its parent, Its sub-items, Items it blocks). A run's note (such as an item in another project skipped) shows in the run log as `Note: …`.
- `automation-schedule`: triggers "On a schedule" (`combobox "How often"`, `"Weekday"` when weekly, `"Hour, in the server's time zone"`) and "A due date comes up" (`spinbutton "Days"`, `combobox "Before or after"`, the hour), each saying the hour is the server's; actions "Notify someone" (`combobox "Who to notify"`: its assignee, reporter, watchers or a member) and "Send to a webhook" (`combobox "Webhook"`, or a link to Webhooks when the project has none).
- `automation-run`: a matching change applies the actions and names the rule in the item's timeline; a non-matching item is left alone.
- `automation-log`: `Run log` on a card lists the item key, outcome (`Succeeded`, `Failed`, `Skipped`), time and error text; the card shows the last run.
- `automation-toggle`: the `Enabled` switch pauses and resumes a rule.
- `automation-broken`: after its label (or state, cycle, module or assignee) is gone, the card shows `Broken` and the problem, the editor shows `Deleted, pick another` and won't save, and runs are logged as `Skipped`.

## How to get to it (user POV)

- Project settings, then `Automation` in the nav, under Webhooks (project admins only; others see "Only project admins can manage automation rules.").

## Driving it with smelp-verify

Preconditions: a normal launch. The journey creates its own label through `labels/create` as setup.

- **Build.** Press `Blank rule` (or a starting point in `list "Starting points"`). Fill `textbox "Rule name"`. `combobox "Trigger"` picks the When. `combobox "Search the item must match"` takes the query and suggests `option "priority:"` and so on; `list "How the search reads"` shows one `listitem` per word. `combobox "Action 1"` picks the action type, then its own picker (`combobox "Label"`, `"State"`, `"Assignee"`, …). Press `Add rule`. A `region` named after the rule appears, reading `When an item is created, if it matches …: add label <name>.` and `Hasn't run yet.`
- **Run.** Create a matching item from `New work item` with `combobox "Type"` and `combobox "Priority"`. Read back with `issues/search` `label:<name>`. The item page's `region "Activity"` shows `Automation: <rule name>`.
- **Log.** On the rule's region press `Run log`; `list "Run log"` has `<key> Succeeded`. The card reads `Last run … on <key>: Succeeded`. `automationRules/find` returns `lastRun` and `problems` for each rule.
- **Toggle.** `switch "Enabled"`; wait for its `aria-checked` to flip before reading `automationRules/find` or reloading.
- **Broken.** Delete the label (`labels/delete` as setup, or the Labels page), reload: the card has `Broken` and `The label it adds was deleted.` The next matching item gets a `skipped` run.
- **Relations.** Set up a parent with sub-items through `issue/create` and `issue/update` `parentId` (setup). Press the "Complete the parent when all sub-items are done" starting point and `Add rule`. Move the last sub-item to Done with `combobox "State"` on its page; the parent reads Done in `issue/find` and its `region "Activity"` shows `Automation: Complete the parent`.
- **Schedule.** Build it in the editor and read it back with `automationRules/find` (`trigger.frequency`, `weekday`, `hour`). A scheduled run waits for its hour on the server's own minute timer, so a live instance shows the stored rule, not a run; the API's fixed-clock tests cover the runs.
- Proven journey: `journeys/automation.mjs` (also checks 375px width and dark mode).

## Gotchas

- Rules run after the request returns, so wait a moment (or poll) before reading the label or the run log back.
- The query is checked as the rule's creator when it's saved: an unknown label in `label:` is refused with a toast.
- Labels are per project and their names must be unique, so give the journey's label a suffix.
- Playwright matches names as case-insensitive substrings: `combobox "State"` also finds "Sub-item's new state", so pass `exact: true`.
