-- A work item template can preset custom field values, which a new item made
-- from it starts with. The value is JSON in the same form as
-- custom_field_value.value. Deleting the template or the field deletes its
-- values. A value that stops being valid, like a person who left the project,
-- is skipped when the template is read.
CREATE TABLE issue_template_field_value (
    templateId TEXT NOT NULL REFERENCES issue_template(id) ON DELETE CASCADE,
    fieldId    TEXT NOT NULL REFERENCES custom_field(id) ON DELETE CASCADE,
    value      TEXT NOT NULL CHECK (json_valid(value)),
    PRIMARY KEY (templateId, fieldId)
) STRICT;

CREATE INDEX issue_template_field_value_field
    ON issue_template_field_value (fieldId);
