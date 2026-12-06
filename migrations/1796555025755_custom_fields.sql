-- Custom fields are a project's own properties for its work items, like
-- "Customer" or "Severity". A project admin defines them in project settings,
-- in the order `position` gives. A name is used once per project, whatever its
-- case. A field's type is fixed once it is made, so its values never need
-- converting.
--
-- `options` holds the choices of a select or multi select field as a JSON array
-- of {"id", "name"} objects, in the order they are offered, and is [] for every
-- other type. Values refer to an option by its id, so renaming an option keeps
-- every value that picked it.
CREATE TABLE custom_field (
    id        TEXT NOT NULL PRIMARY KEY,
    projectId TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    name      TEXT NOT NULL,
    type      TEXT NOT NULL CHECK (type IN (
        'text', 'number', 'date', 'select', 'multi_select', 'person', 'url',
        'checkbox'
    )),
    options   TEXT NOT NULL DEFAULT '[]'
        CHECK (json_valid(options) AND json_type(options) = 'array'),
    position  INTEGER NOT NULL,
    createdAt INTEGER NOT NULL,
    updatedAt INTEGER NOT NULL
) STRICT;

CREATE UNIQUE INDEX custom_field_project_name
    ON custom_field (projectId, name COLLATE NOCASE);
CREATE INDEX custom_field_project_position ON custom_field (projectId, position);

-- A work item's value for one field, at most one per field and item. The value is
-- JSON so every type fits one column: a string for text, url and date
-- (YYYY-MM-DD), a number for number, an option id for select, an array of option
-- ids for multi select, a user id for person, and true or false for checkbox. An
-- item with no value for a field has no row. Deleting the field or the item
-- deletes its values.
CREATE TABLE custom_field_value (
    fieldId   TEXT NOT NULL REFERENCES custom_field(id) ON DELETE CASCADE,
    issueId   TEXT NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
    value     TEXT NOT NULL CHECK (json_valid(value)),
    updatedAt INTEGER NOT NULL,
    PRIMARY KEY (fieldId, issueId)
) STRICT;

CREATE INDEX custom_field_value_issue ON custom_field_value (issueId);
