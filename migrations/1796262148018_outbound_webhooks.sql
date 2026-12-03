-- Outbound webhooks: a workspace or project admin names an address and the
-- events to send there, and smelp POSTs each one as signed JSON. projectId is
-- null for a webhook on the whole workspace. events is a JSON array of event
-- types, checked by the API so a new event type needs no table rebuild. secret
-- signs every delivery, so it is kept as it is.
CREATE TABLE webhook (
    id          TEXT NOT NULL PRIMARY KEY,
    workspaceId TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    projectId   TEXT REFERENCES project(id) ON DELETE CASCADE,
    url         TEXT NOT NULL,
    events      TEXT NOT NULL,
    secret      TEXT NOT NULL,
    active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    createdBy   TEXT REFERENCES auth_user(id) ON DELETE SET NULL,
    createdAt   INTEGER NOT NULL
) STRICT;

CREATE INDEX webhook_workspace ON webhook (workspaceId, projectId);
CREATE INDEX webhook_project ON webhook (projectId);
CREATE INDEX webhook_created_by ON webhook (createdBy);

-- One event sent to one webhook, kept for the delivery log and pruned after a
-- while. body is the exact JSON sent, so a redelivery sends the same event.
-- nextAttemptAt is when it is next due, or null once it succeeded or gave up.
CREATE TABLE webhook_delivery (
    id             TEXT NOT NULL PRIMARY KEY,
    webhookId      TEXT NOT NULL REFERENCES webhook(id) ON DELETE CASCADE,
    eventId        TEXT NOT NULL,
    eventType      TEXT NOT NULL,
    body           TEXT NOT NULL,
    status         TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'succeeded', 'failed')),
    attempts       INTEGER NOT NULL DEFAULT 0,
    responseStatus INTEGER,
    error          TEXT,
    nextAttemptAt  INTEGER,
    createdAt      INTEGER NOT NULL,
    completedAt    INTEGER
) STRICT;

CREATE INDEX webhook_delivery_webhook ON webhook_delivery (webhookId, createdAt);
CREATE INDEX webhook_delivery_due ON webhook_delivery (nextAttemptAt) WHERE nextAttemptAt IS NOT NULL;
CREATE INDEX webhook_delivery_created ON webhook_delivery (createdAt);
