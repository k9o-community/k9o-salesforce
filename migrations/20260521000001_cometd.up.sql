-- k9o-salesforce — CometD Platform Event / CDC subscriber substrate.
--
-- Adds replay_id tracking (PK on replayId) + (replayId cursor
-- + 72h replay window) + (replay-gap recovery).

ALTER TABLE salesforce_events
  ADD COLUMN replay_id      BIGINT,
  ADD COLUMN channel        TEXT NOT NULL DEFAULT '',
  ADD COLUMN change_type    TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX salesforce_events_replay_dedup
  ON salesforce_events (salesforce_org_id, channel, replay_id)
  WHERE replay_id IS NOT NULL;

CREATE TABLE salesforce_subscription_cursors (
  salesforce_org_id     TEXT NOT NULL,
  channel               TEXT NOT NULL,
  last_replay_id        BIGINT NOT NULL DEFAULT -1,
  lag_events            BIGINT NOT NULL DEFAULT 0,
  last_event_at         TIMESTAMPTZ,
  last_error            TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (salesforce_org_id, channel)
);

CREATE INDEX salesforce_subscription_cursors_by_org
  ON salesforce_subscription_cursors (salesforce_org_id);
