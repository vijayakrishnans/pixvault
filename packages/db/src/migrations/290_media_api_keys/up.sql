-- 290_media_api_keys: library API keys (PV9, PV-49).
--
-- Context: media
-- A key belongs to one library of one org and carries a role cap (viewer, uploader or editor; never manager). It
-- acts as the member who created it, limited to the cap: when that member loses access, the key stops working.
-- Only the SHA-256 of the key is stored, with a short public prefix for display. Revoked keys are kept for the
-- record. Additive only.

CREATE TABLE IF NOT EXISTS media_api_keys (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL,
  library_id    TEXT NOT NULL,
  label         TEXT NOT NULL DEFAULT '',
  role          TEXT NOT NULL,
  key_prefix    TEXT NOT NULL,
  key_hash      TEXT NOT NULL,
  created_by    TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  expires_at    TEXT,
  last_used_at  TEXT,
  revoked_at    TEXT,
  revoked_by    TEXT,
  CONSTRAINT media_api_keys_role_check CHECK (role IN ('viewer', 'uploader', 'editor'))
);

CREATE UNIQUE INDEX IF NOT EXISTS media_api_keys_hash_idx ON media_api_keys (key_hash);
CREATE INDEX IF NOT EXISTS media_api_keys_library_idx ON media_api_keys (org_id, library_id, created_at DESC);

-- table media_api_keys: Library-scoped API keys. Only the hash and a display prefix are stored.
-- column media_api_keys.created_by: The member the key acts as (their actor id). Opaque reference.
-- column media_api_keys.role: The most the key may do; the creator's current role still applies.
