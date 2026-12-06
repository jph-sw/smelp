-- Which releases a work item belongs to. `kind` is 'fix' for a release that
-- ships the work (its fix release) and 'affects' for one a bug was found in.
-- An item can have several of each, and the same release as both. Releases
-- come from the item's own project. Deleting the item or the release removes
-- the link.
CREATE TABLE issue_release (
    issueId   TEXT NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
    releaseId TEXT NOT NULL REFERENCES release(id) ON DELETE CASCADE,
    kind      TEXT NOT NULL CHECK (kind IN ('fix', 'affects')),
    PRIMARY KEY (issueId, kind, releaseId)
) STRICT;

CREATE INDEX issue_release_release ON issue_release (releaseId, kind);
