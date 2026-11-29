# Cycles

A member groups a project's work items into time-boxed cycles. A cycle's page shows its progress and burn-up, and its planner moves items between the project's Backlog and the cycle while it shows the planned points against the recent velocity. Only the planner is mapped so far.

## Sub-features

- `plan-button`: the `+` (`Add <KEY> to cycle`) and `−` (`Remove <KEY> from cycle`) buttons move one item. These are the keyboard path.
- `plan-drag`: a row dragged by the pointer moves between the `Backlog` and `In this cycle` panes. The pane under the pointer gets `data-drop-target`, and the dragged row gets `data-dragging`.
- `plan-select`: each Backlog row has a `Select <KEY>` checkbox. With any ticked, the Backlog header shows `Add <N> to cycle`, which adds them all.
- `plan-summary`: the `In this cycle` header reads `<N> points`, then `<N> unestimated`, `velocity <N> points` and `over velocity` when they apply.

## How to get to it (user POV)

- Open a project's `Cycles` tab, open a cycle, and press `Plan`. The planner is the cycle page with `?plan=true`, and `Done planning` closes it.
- People who can't write don't get `Plan`.

## Driving it with smelp-verify

Preconditions:

- The baseline seed. Create cycles with `cycles/create` and items with `issue/create` through `page.request`. Velocity needs a completed cycle, meaning its end date is past, with committed points.
- `journeys/cycle-planner.mjs` proves `plan-drag`, `plan-select` and `plan-summary`. Run it as is, or copy it.

Actions:

- **Drag.** Pointer down on the row's title link, move more than 5px, move over the other pane's `section` in steps, then release. The row shows in the other pane's list (`list` named `Backlog` or `In this cycle`) and the summary changes.
- **Select.** Tick `Select <KEY>` checkboxes, then press `Add <N> to cycle`. The rows move and the button goes away.
- **Proof.** Reload, then read `cycleId` from `issues/find` for each moved item.

## Gotchas

- Cycles in one project can't share a day, so `cycles/create` returns 409 for overlapping dates. Give each run its own dates.
- A press on a checkbox or the `+`/`−` button never starts a drag. Grab the title or the row.
- A single `mouse.move` jump may not register as a drag. Move in steps.
- An empty pane has no `list`, only its empty text. Target the `section` that holds the pane's heading.
