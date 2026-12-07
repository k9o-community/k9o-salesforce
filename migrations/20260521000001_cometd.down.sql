DROP TABLE IF EXISTS salesforce_subscription_cursors;
DROP INDEX IF EXISTS salesforce_events_replay_dedup;
ALTER TABLE salesforce_events
  DROP COLUMN IF EXISTS change_type,
  DROP COLUMN IF EXISTS channel,
  DROP COLUMN IF EXISTS replay_id;
