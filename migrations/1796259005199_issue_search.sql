-- Full-text search over each work item's title, description and comments. There's
-- one search row per item, with all its comments in one column, so a search whose
-- words are spread over the title and a comment still finds the item.
--
-- Triggers keep it current, so every write path (the API, imports, the GitHub
-- webhook, intake) stays searchable without remembering to. A migration that
-- rebuilds issue or comment drops their triggers with the table and must create
-- them again.

-- Gives each item a stable integer for the search table's rowid. The issue table's
-- own rowid can change on VACUUM, and the key is text.
CREATE TABLE issue_search_row (
    id INTEGER PRIMARY KEY,
    issueId TEXT NOT NULL UNIQUE
) STRICT;

CREATE VIRTUAL TABLE issue_search USING fts5(
    title,
    description,
    comments,
    tokenize = 'unicode61 remove_diacritics 2',
    prefix = '2 3'
);

-- Descriptions and comments are Markdown. Mentions are stored as
-- @[Name](user:<id>) and attachments as ![name](/api/attachments/<id>), which
-- would make "user", "api" and "attachments" match almost everything, so those
-- parts are cut. Other Markdown punctuation is a separator to the tokenizer.
--
-- Triggers on issue never read comment, and triggers on comment never read
-- issue: SQLite checks every trigger when a table is renamed, so a rebuild of
-- either table would otherwise fail on the moment the other one's name is free.

INSERT INTO issue_search_row (issueId) SELECT id FROM issue;

INSERT INTO issue_search (rowid, title, description, comments)
SELECT
    r.id,
    issue.title,
    replace(replace(issue.description, '](user:', ']('), '(/api/attachments/', '('),
    coalesce((
        SELECT group_concat(
            replace(replace(comment.body, '](user:', ']('), '(/api/attachments/', '('),
            char(10)
        )
        FROM comment
        WHERE comment.issueId = issue.id
    ), '')
FROM issue_search_row r
JOIN issue ON issue.id = r.issueId;

CREATE TRIGGER issue_search_insert AFTER INSERT ON issue BEGIN
    INSERT OR IGNORE INTO issue_search_row (issueId) VALUES (new.id);
    DELETE FROM issue_search
    WHERE rowid = (SELECT id FROM issue_search_row WHERE issueId = new.id);
    INSERT INTO issue_search (rowid, title, description, comments)
    SELECT
        id,
        new.title,
        replace(replace(new.description, '](user:', ']('), '(/api/attachments/', '('),
        ''
    FROM issue_search_row
    WHERE issueId = new.id;
END;

CREATE TRIGGER issue_search_update AFTER UPDATE OF title, description ON issue BEGIN
    UPDATE issue_search SET
        title = new.title,
        description = replace(replace(new.description, '](user:', ']('), '(/api/attachments/', '(')
    WHERE rowid = (SELECT id FROM issue_search_row WHERE issueId = new.id);
END;

CREATE TRIGGER issue_search_delete AFTER DELETE ON issue BEGIN
    DELETE FROM issue_search
    WHERE rowid = (SELECT id FROM issue_search_row WHERE issueId = old.id);
    DELETE FROM issue_search_row WHERE issueId = old.id;
END;

-- Any change to a comment rewrites its item's comments column. Deleting an item
-- deletes its comments too, and by then the item's search row is gone, so these
-- find nothing to write.
CREATE TRIGGER issue_search_comment_insert AFTER INSERT ON comment BEGIN
    UPDATE issue_search SET comments = coalesce((
        SELECT group_concat(
            replace(replace(body, '](user:', ']('), '(/api/attachments/', '('),
            char(10)
        )
        FROM comment WHERE issueId = new.issueId
    ), '')
    WHERE rowid = (SELECT id FROM issue_search_row WHERE issueId = new.issueId);
END;

CREATE TRIGGER issue_search_comment_update AFTER UPDATE OF body, issueId ON comment BEGIN
    UPDATE issue_search SET comments = coalesce((
        SELECT group_concat(
            replace(replace(body, '](user:', ']('), '(/api/attachments/', '('),
            char(10)
        )
        FROM comment WHERE issueId = issue_search_row.issueId
    ), '')
    FROM issue_search_row
    WHERE issue_search_row.id = issue_search.rowid
        AND issue_search_row.issueId IN (old.issueId, new.issueId);
END;

CREATE TRIGGER issue_search_comment_delete AFTER DELETE ON comment BEGIN
    UPDATE issue_search SET comments = coalesce((
        SELECT group_concat(
            replace(replace(body, '](user:', ']('), '(/api/attachments/', '('),
            char(10)
        )
        FROM comment WHERE issueId = old.issueId
    ), '')
    WHERE rowid = (SELECT id FROM issue_search_row WHERE issueId = old.issueId);
END;
