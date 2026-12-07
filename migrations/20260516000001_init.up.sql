-- k9o-salesforce — initial schema (6 tables).

CREATE TABLE salesforce_events (
  event_id            TEXT PRIMARY KEY,                -- caller-generated UUID per delivery
  object_type         TEXT NOT NULL,                   -- "Account" | "Contact" | "Opportunity" | "Lead"
  action              TEXT NOT NULL,                   -- "created" | "updated" | "deleted" | "stage_changed" | ...
  salesforce_org_id   TEXT NOT NULL,                   -- 00Dxx...
  record_id           TEXT NOT NULL,                   -- 001xx... / 003xx... / etc.
  payload             JSONB NOT NULL,
  occurred_at_seconds BIGINT NOT NULL,
  received_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX salesforce_events_by_org_received
  ON salesforce_events (salesforce_org_id, received_at DESC);
CREATE INDEX salesforce_events_by_object
  ON salesforce_events (object_type, received_at DESC);
CREATE INDEX salesforce_events_by_record
  ON salesforce_events (record_id, received_at DESC);

CREATE TABLE salesforce_accounts (
  salesforce_org_id   TEXT NOT NULL,
  record_id           TEXT NOT NULL,                   -- 001xx...
  name                TEXT NOT NULL,
  industry            TEXT NOT NULL DEFAULT '',
  type                TEXT NOT NULL DEFAULT '',
  annual_revenue      BIGINT NOT NULL DEFAULT 0,
  website             TEXT NOT NULL DEFAULT '',
  owner_id            TEXT NOT NULL,
  last_event_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (salesforce_org_id, record_id)
);

CREATE INDEX salesforce_accounts_by_owner
  ON salesforce_accounts (salesforce_org_id, owner_id);

CREATE TABLE salesforce_contacts (
  salesforce_org_id   TEXT NOT NULL,
  record_id           TEXT NOT NULL,                   -- 003xx...
  account_id          TEXT NOT NULL DEFAULT '',
  first_name          TEXT NOT NULL DEFAULT '',
  last_name           TEXT NOT NULL,
  email               TEXT NOT NULL DEFAULT '',
  phone               TEXT NOT NULL DEFAULT '',
  title               TEXT NOT NULL DEFAULT '',
  owner_id            TEXT NOT NULL,
  last_event_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (salesforce_org_id, record_id)
);

CREATE INDEX salesforce_contacts_by_account
  ON salesforce_contacts (salesforce_org_id, account_id);
CREATE INDEX salesforce_contacts_by_email
  ON salesforce_contacts (salesforce_org_id, lower(email)) WHERE email <> '';

CREATE TABLE salesforce_opportunities (
  salesforce_org_id   TEXT NOT NULL,
  record_id           TEXT NOT NULL,                   -- 006xx...
  account_id          TEXT NOT NULL DEFAULT '',
  name                TEXT NOT NULL,
  stage_name          TEXT NOT NULL,
  amount              BIGINT NOT NULL DEFAULT 0,
  probability         INTEGER NOT NULL DEFAULT 0,
  close_date          TEXT NOT NULL DEFAULT '',        -- ISO date YYYY-MM-DD
  is_closed           BOOLEAN NOT NULL DEFAULT false,
  is_won              BOOLEAN NOT NULL DEFAULT false,
  owner_id            TEXT NOT NULL,
  last_event_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (salesforce_org_id, record_id)
);

CREATE INDEX salesforce_opportunities_by_stage
  ON salesforce_opportunities (salesforce_org_id, stage_name);
CREATE INDEX salesforce_opportunities_by_account
  ON salesforce_opportunities (salesforce_org_id, account_id);
CREATE INDEX salesforce_opportunities_open
  ON salesforce_opportunities (salesforce_org_id, is_closed) WHERE is_closed = false;

CREATE TABLE salesforce_leads (
  salesforce_org_id           TEXT NOT NULL,
  record_id                   TEXT NOT NULL,           -- 00Qxx...
  first_name                  TEXT NOT NULL DEFAULT '',
  last_name                   TEXT NOT NULL,
  email                       TEXT NOT NULL DEFAULT '',
  company                     TEXT NOT NULL,
  status                      TEXT NOT NULL,
  is_converted                BOOLEAN NOT NULL DEFAULT false,
  converted_account_id        TEXT NOT NULL DEFAULT '',
  converted_contact_id        TEXT NOT NULL DEFAULT '',
  converted_opportunity_id    TEXT NOT NULL DEFAULT '',
  owner_id                    TEXT NOT NULL,
  last_event_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (salesforce_org_id, record_id)
);

CREATE INDEX salesforce_leads_by_status
  ON salesforce_leads (salesforce_org_id, status);
CREATE INDEX salesforce_leads_unconverted
  ON salesforce_leads (salesforce_org_id, is_converted) WHERE is_converted = false;

CREATE TABLE salesforce_sync_state (
  salesforce_org_id     TEXT PRIMARY KEY,              -- 00Dxx...
  instance_url          TEXT NOT NULL,                 -- "https://acme.my.salesforce.com"
  environment           TEXT NOT NULL,                 -- "production" | "sandbox"
  identity_url          TEXT NOT NULL DEFAULT '',
  scope                 TEXT NOT NULL,
  token_expires_at      BIGINT NOT NULL DEFAULT 0,     -- unix seconds
  last_event_id         TEXT,
  last_event_received   TIMESTAMPTZ,
  installed_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
