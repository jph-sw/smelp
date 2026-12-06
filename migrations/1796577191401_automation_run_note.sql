-- What a run left out without failing, such as a target item in another
-- project, which a rule never changes.
ALTER TABLE automation_run ADD COLUMN note TEXT;
