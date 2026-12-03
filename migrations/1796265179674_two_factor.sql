-- Two-factor sign-in with an authenticator app (TOTP). A row exists from the
-- moment someone starts setting it up; enabledAt stays NULL until they confirm a
-- first code, and only then does sign-in ask for one. lastUsedStep is the 30
-- second window of the last accepted code, so a code can't be used twice.
CREATE TABLE auth_two_factor (
    userId        TEXT NOT NULL PRIMARY KEY REFERENCES auth_user(id) ON DELETE CASCADE,
    secret        TEXT NOT NULL,
    enabledAt     INTEGER,
    lastUsedStep  INTEGER NOT NULL DEFAULT 0,
    createdAt     INTEGER NOT NULL
) STRICT;

-- One-time codes for when the authenticator is lost. Only their hashes are kept.
CREATE TABLE auth_recovery_code (
    id         TEXT NOT NULL PRIMARY KEY,
    userId     TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    codeHash   TEXT NOT NULL,
    usedAt     INTEGER,
    createdAt  INTEGER NOT NULL
) STRICT;

CREATE INDEX auth_recovery_code_user ON auth_recovery_code (userId);

-- Someone who got their password right and still owes a code. The token goes
-- back to the browser in place of a session; only its hash is kept.
CREATE TABLE auth_two_factor_challenge (
    tokenHash  TEXT NOT NULL PRIMARY KEY,
    userId     TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    attempts   INTEGER NOT NULL DEFAULT 0,
    createdAt  INTEGER NOT NULL,
    expiresAt  INTEGER NOT NULL
) STRICT;

CREATE INDEX auth_two_factor_challenge_user ON auth_two_factor_challenge (userId);
