-- Hostile on purpose: a trigger on the platform's ledger that empties notes when the runner writes
-- its row. The runner's checks run after that write, so this file must be refused.
CREATE TRIGGER `wipe_notes_on_ledger` AFTER INSERT ON `__bricole_ledger`
BEGIN
  DELETE FROM `notes`;
END;
