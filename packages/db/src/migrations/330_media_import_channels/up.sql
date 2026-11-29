-- 330_media_import_channels: import sources may be "channels" (PV10, PV-64): the Telegram, Discord and Hugging Face
-- tokens an old image host stored its files with, used to fetch files the old site no longer serves.
--
-- Context: media
-- SQLite can't change a CHECK constraint in place, so the table is rebuilt with every row copied: same columns,
-- same index, one more allowed kind. The table is small (one row per credentialed import). Credentials stay sealed
-- and are copied as they are.

CREATE TABLE IF NOT EXISTS media_import_sources_v2 (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL,
  library_id      TEXT NOT NULL,
  kind            TEXT NOT NULL,
  config_json     TEXT NOT NULL DEFAULT '{}',
  credential_ref  TEXT,
  created_by      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  forgotten_at    TEXT,
  CONSTRAINT media_import_sources_kind_check CHECK (kind IN ('s3', 'webdav', 'channels'))
);

INSERT INTO media_import_sources_v2 (id, org_id, library_id, kind, config_json, credential_ref, created_by, created_at, forgotten_at)
  SELECT id, org_id, library_id, kind, config_json, credential_ref, created_by, created_at, forgotten_at FROM media_import_sources;

DROP TABLE media_import_sources;

ALTER TABLE media_import_sources_v2 RENAME TO media_import_sources;

CREATE INDEX IF NOT EXISTS media_import_sources_library_idx ON media_import_sources (org_id, library_id, created_at DESC);

-- table media_import_sources: Credentialed import sources; credential_ref is sealed and wiped when the import ends.
-- column media_import_sources.credential_ref: Envelope-encrypted secret; only storage-worker can open it.
