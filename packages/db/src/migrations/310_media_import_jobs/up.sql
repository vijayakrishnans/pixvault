-- 310_media_import_jobs: what imports (PV10, PV-61) need beyond the table 200_media_control created empty.
--
-- Context: media
-- source_ref is where the files come from, without secrets (e.g. an ImgBed instance's https origin). manifest_key is
-- the R2 key of the normalised list of files to import (deleted when the job ends). stats_json counts what happened
-- and keeps up to 100 failures for the report. Additive only.

ALTER TABLE media_import_jobs ADD COLUMN label TEXT NOT NULL DEFAULT '';
ALTER TABLE media_import_jobs ADD COLUMN source_ref TEXT NOT NULL DEFAULT '';
ALTER TABLE media_import_jobs ADD COLUMN manifest_key TEXT;
ALTER TABLE media_import_jobs ADD COLUMN error TEXT;
ALTER TABLE media_import_jobs ADD COLUMN finished_at TEXT;
