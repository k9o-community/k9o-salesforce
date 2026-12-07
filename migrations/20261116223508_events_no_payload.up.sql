-- 1.0.8: salesforce_events keeps only the parsed fields; the raw change-event body is no longer stored.
ALTER TABLE salesforce_events DROP COLUMN payload;
