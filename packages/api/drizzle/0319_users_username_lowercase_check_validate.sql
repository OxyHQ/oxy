-- oxy:deploy-phase=post
-- ADR 0074: validate 0318 over the existing rows (SHARE UPDATE EXCLUSIVE: reads and writes
-- go on). Passes once 0316/0317 have lowercased every username; if one still has a capital
-- this fails, names the constraint, and `0317`'s statement is the repair.
ALTER TABLE "users" VALIDATE CONSTRAINT "users_username_lowercase_check";
