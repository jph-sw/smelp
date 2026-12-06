# Automation rules

A project admin builds rules on the project's Automation settings page: when something happens to a work item (the trigger), if the item matches a search (optional), do one or more things to it (actions). Rules run in the background right after the change that starts them, and what they change shows in the timeline as `Automation: <rule name>`. Each rule card shows an Enabled switch, a sentence describing the rule, its last run's time and outcome, and a run log. A rule that names a state, label, cycle, module or person that's gone shows as `Broken`, says what's missing, and is skipped instead of run.

## Sub-features

- `automation-build`: the editor's three steps, When (trigger and its options), If (a search with filter suggestions and highlighted tokens) and Then (actions, several allowed).
- `automation-starting-points`: "Assign on state change", "Label urgent bugs" and "Comment when moved to Done" fill the editor; `Blank rule` starts empty.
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
- Proven journey: `journeys/automation.mjs` (also checks 375px width and dark mode).

## Gotchas

- Rules run after the request returns, so wait a moment (or poll) before reading the label or the run log back.
- The query is checked as the rule's creator when it's saved: an unknown label in `label:` is refused with a toast.
- Labels are per project and their names must be unique, so give the journey's label a suffix.
