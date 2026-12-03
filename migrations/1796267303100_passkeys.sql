-- Passkeys (WebAuthn credentials). id is the credential id, base64url, as the
-- browser hands it back at sign-in. publicKey is the COSE key the authenticator
-- made; counter is its signature counter (0 for most passkeys, which don't count).
CREATE TABLE auth_passkey (
    id          TEXT NOT NULL PRIMARY KEY,
    userId      TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    publicKey   BLOB NOT NULL,
    counter     INTEGER NOT NULL DEFAULT 0,
    transports  TEXT,
    createdAt   INTEGER NOT NULL,
    lastUsedAt  INTEGER
) STRICT;

CREATE INDEX auth_passkey_user ON auth_passkey (userId);

-- A WebAuthn challenge waiting for the browser's answer. The token goes back to
-- the browser and only its hash is kept. userId is set while adding a passkey
-- and NULL while signing in, when nobody is known yet.
CREATE TABLE auth_passkey_challenge (
    tokenHash  TEXT NOT NULL PRIMARY KEY,
    userId     TEXT REFERENCES auth_user(id) ON DELETE CASCADE,
    challenge  TEXT NOT NULL,
    expiresAt  INTEGER NOT NULL
) STRICT;
