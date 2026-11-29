-- 320_media_import_sources: where an import reads from, when that needs credentials (PV10, PV-63): an S3-compatible
-- bucket or a WebDAV server.
--
-- Context: media
-- Only storage-worker opens credential_ref (envelope-encrypted under STORAGE_KEK, bound to org, library and source
-- id). config_json holds the address and options, never secrets. When the import ends the credential is wiped
-- (credential_ref NULL, forgotten_at set); the row stays as the record of where the files came from.

CREATE TABLE IF NOT EXISTS media_import_sources (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL,
  library_id      TEXT NOT NULL,
  kind            TEXT NOT NULL,
  config_json     TEXT NOT NULL DEFAULT '{}',
  credential_ref  TEXT,
  created_by      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  forgotten_at    TEXT,
  CONSTRAINT media_import_sources_kind_check CHECK (kind IN ('s3', 'webdav'))
);

CREATE INDEX IF NOT EXISTS media_import_sources_library_idx ON media_import_sources (org_id, library_id, created_at DESC);

-- table media_import_sources: Credentialed import sources; credential_ref is sealed and wiped when the import ends.
-- column media_import_sources.credential_ref: Envelope-encrypted secret; only storage-worker can open it.
