ALTER TABLE salesforce_events ADD COLUMN payload JSONB NOT NULL DEFAULT '{}';
