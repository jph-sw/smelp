-- The most cards a board column should hold. NULL means no limit. The board
-- flags a column whose count goes over it; nothing stops a move.
ALTER TABLE state ADD COLUMN wipLimit INTEGER;
