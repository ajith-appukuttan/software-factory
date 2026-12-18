-- Stage 14: which subagent made a call ("Researcher: Acme pricing"); NULL for the main agent.
ALTER TABLE audit_log ADD COLUMN agent TEXT;
