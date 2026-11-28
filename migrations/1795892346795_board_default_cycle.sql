-- 1 when the board opens on the current cycle if no cycle is chosen; 0 otherwise.
ALTER TABLE project ADD COLUMN boardOpensOnCurrentCycle INTEGER NOT NULL DEFAULT 0;
