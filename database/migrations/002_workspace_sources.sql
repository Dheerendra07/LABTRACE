ALTER TABLE workspaces
  ADD COLUMN is_default BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX workspaces_single_default_idx
  ON workspaces(is_default)
  WHERE is_default = TRUE;

INSERT INTO workspaces (name, is_default)
VALUES ('LABTRACE Research Workspace', TRUE)
ON CONFLICT DO NOTHING;

ALTER TABLE document_versions
  ADD COLUMN source_file_name TEXT NOT NULL DEFAULT 'research.pdf';

CREATE INDEX experiments_workspace_outcome_idx
  ON experiments(workspace_id, outcome_status, created_at DESC);
