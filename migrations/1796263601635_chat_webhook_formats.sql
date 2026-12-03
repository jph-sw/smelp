-- A webhook can post to a chat service instead of sending smelp's own JSON.
-- format says which: json (signed smelp events), slack, discord, mattermost or
-- ntfy. It is checked by the API, so a new service needs no table rebuild.
-- appUrl is the address people reached smelp at when the webhook was saved, so
-- chat messages can link to items on an install without APP_URL set.
ALTER TABLE webhook ADD COLUMN format TEXT NOT NULL DEFAULT 'json';
ALTER TABLE webhook ADD COLUMN appUrl TEXT;
