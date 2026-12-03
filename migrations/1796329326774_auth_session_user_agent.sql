-- The browser a session was signed in from, so account settings can name each
-- signed-in device. Sessions from before this have none and show as unknown.
ALTER TABLE auth_session ADD COLUMN userAgent TEXT;
