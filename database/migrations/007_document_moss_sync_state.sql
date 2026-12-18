ALTER TABLE document_versions
  ADD COLUMN moss_sync_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (moss_sync_status IN ('pending', 'synced', 'failed')),
  ADD COLUMN moss_sync_attempts INTEGER NOT NULL DEFAULT 0
    CHECK (moss_sync_attempts >= 0),
  ADD COLUMN moss_synced_at TIMESTAMPTZ,
  ADD COLUMN moss_sync_last_error TEXT;

CREATE INDEX document_versions_workspace_sync_idx
  ON document_versions(workspace_id, moss_sync_status, ingested_at DESC);
