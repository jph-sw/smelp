# Webhooks

A workspace or project admin adds a webhook: a format (`Send as`), a payload URL and the work item events to send. JSON webhooks get smelp's signed events; Slack, Discord, Mattermost and ntfy get a short message saying who did what to which item, linking it. smelp shows a generated secret once, then POSTs each matching event as JSON signed with HMAC-SHA256 (`X-Smelp-Signature: sha256=<hex>` over `<X-Smelp-Timestamp>.<body>`). Each webhook has a log of recent deliveries with their outcome and a Redeliver button. A workspace webhook only hears about public projects; a private project's items go only to that project's own webhooks.

## Sub-features

- `webhook-add`: add a webhook with a URL and events; the secret shows once.
- `webhook-deliver`: a matching event reaches the URL, signed with the secret.
- `webhook-log`: `Recent deliveries` lists outcomes; failed and delivered ones can be redelivered, and a failure is retried with backoff.
- `webhook-pause`: the `Active` switch pauses deliveries.
- `webhook-chat`: a Slack, Discord, Mattermost or ntfy preset posts a readable message with the item link; a new one starts on created, state changed and commented; `Send test message` posts right away and toasts the outcome.
- `webhook-scope`: the workspace's own Webhooks page, apart from each project's.
- `webhook-report`: `Report received` (`intake_report.created`) fires when a report reaches the project's triage queue; its payload has the project and the report's title, never the description, and chat presets link `/<ws>/projects/<project>#triage`.
- `webhook-release`: `Release released` (`release.released`) fires when a release turns released (Mark released, or its status set by hand), once; its payload has the project, the release's name and its release date, and chat presets say "<who> released <name> in <project>", linking `/<ws>/projects/<project>/releases`. `Release added` and `Release removed` (`issue.release_added`/`issue.release_removed`) are item events like the rest.
- `webhook-private`: private and loopback addresses are refused unless `WEBHOOK_ALLOW_PRIVATE_ADDRESSES=true`.

## How to get to it (user POV)

- Project settings, then `Webhooks` in the nav (project admins).
- Workspace settings, then `Webhooks` under Integrations (workspace admins).

## Driving it with smelp-verify

Preconditions: launch with `WEBHOOK_ALLOW_PRIVATE_ADDRESSES=true SMELP_RUN=<id> smelp-verify launch` so the journey's listener on 127.0.0.1 is allowed. The journey starts its own Node HTTP listener.

- **Add.** Fill `getByRole("textbox", { name: "Payload URL" })`, tick events with `getByRole("checkbox", { name: "State changed" })` or `All work item events`, press `Add webhook`. A `region` named after the URL appears with a read-only `textbox "Secret"` holding `whsec_…`.
- **Deliver.** Change an item's `State` combobox. The listener gets `X-Smelp-Event: issue.status_changed` and a signature that matches the shown secret.
- **Log.** In the webhook's region press `Recent deliveries`; `list "Recent deliveries"` shows `Delivered (200)` or `Retrying, 1 attempt so far (500)`. `Redeliver` sends a new delivery with the same event.
- **Chat preset.** Pick `getByRole("combobox", { name: "Send as" })` then `option "Discord"` before filling the URL. The card's summary starts `Discord: `. `Send test message` toasts `Test message sent.`; the listener gets `{ embeds: [{ title: "<key> <title>", url, description }] }`.
- **Pause.** `switch "Active"`. Read back with `page.request.post("/rpc/webhooks/find", { data: { json: { workspaceId, projectId } } })`; the secret is never in it.
- Proven journey: `journeys/webhooks.mjs`.

## Gotchas

- Without `WEBHOOK_ALLOW_PRIVATE_ADDRESSES=true` at launch, adding a 127.0.0.1 URL is refused with "This address is on a private network…".
- Retries are 30 seconds or more apart, so a journey sees a failed delivery as `Retrying`, not `Failed`.
- Wait for the `Active` switch's `aria-checked` to change before reloading, or the reload can cut its request off.
