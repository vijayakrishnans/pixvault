-- 300_media_notifications: in-app notifications (PV-51), so people hear about mentions, new library roles and
-- files arriving through their upload links without email.
--
-- Context: media
-- One row per person per event. dedupe_key makes writes idempotent, and lets repeated events fold into one row
-- (files arriving through one upload link within an hour bump a count). data_json holds display text only (file
-- and library names, a short comment excerpt), never file contents or links with secrets. Rows older than 90 days
-- are pruned when their recipient reads. Additive only.

CREATE TABLE IF NOT EXISTS media_notifications (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  library_id  TEXT NOT NULL,
  recipient   TEXT NOT NULL,
  kind        TEXT NOT NULL,
  actor       TEXT,
  file_id     TEXT,
  data_json   TEXT NOT NULL DEFAULT '{}',
  dedupe_key  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  read_at     TEXT,
  CONSTRAINT media_notifications_kind_check CHECK (kind IN ('comment_mention', 'library_role', 'upload_received'))
);

CREATE UNIQUE INDEX IF NOT EXISTS media_notifications_dedupe_idx ON media_notifications (dedupe_key);
CREATE INDEX IF NOT EXISTS media_notifications_recipient_idx ON media_notifications (recipient, created_at DESC);

-- table media_notifications: In-app notifications, one per recipient per event. Display text only.
-- column media_notifications.recipient: The user the notification is for (UUID). Opaque reference.
