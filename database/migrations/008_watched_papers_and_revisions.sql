-- Papers know who they are (DOI) and are watched for retractions; experiments
-- keep what they used to say; lost evidence is remembered; a workspace says
-- what kind of research it holds.

-- Papers --------------------------------------------------------------------
ALTER TABLE documents
  ADD COLUMN doi TEXT,
  ADD COLUMN authors TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN published_year INTEGER CHECK (published_year BETWEEN 1000 AND 2200),
  ADD COLUMN venue TEXT,
  -- Worst standing notice, kept here so every read of a source can show it.
  ADD COLUMN flag TEXT CHECK (flag IN ('retracted', 'concern', 'corrected')),
  ADD COLUMN flagged_at TIMESTAMPTZ,
  ADD COLUMN flag_acknowledged_at TIMESTAMPTZ,
  ADD COLUMN registry_checked_at TIMESTAMPTZ,
  -- The registry's version number when first seen (preprints), to notice newer ones.
  ADD COLUMN registry_version INTEGER;
CREATE UNIQUE INDEX documents_doi_idx ON documents(workspace_id, lower(doi)) WHERE doi IS NOT NULL;
CREATE INDEX documents_registry_due_idx ON documents(registry_checked_at NULLS FIRST) WHERE doi IS NOT NULL;

-- A reference has a citation and perhaps an abstract, but not the paper itself.
ALTER TABLE document_versions ADD COLUMN is_reference BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE source_notices (
  workspace_id UUID NOT NULL,
  document_id UUID NOT NULL,
  notice_key TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('retracted', 'concern', 'corrected', 'info')),
  label TEXT NOT NULL,
  notice_doi TEXT,
  published_on DATE,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id, notice_key),
  FOREIGN KEY (workspace_id, document_id) REFERENCES documents(workspace_id, id) ON DELETE CASCADE
);

-- Findings ------------------------------------------------------------------
-- Deleting a source removes its evidence links; this remembers that it happened.
ALTER TABLE findings ADD COLUMN evidence_lost_at TIMESTAMPTZ;

-- Experiments ---------------------------------------------------------------
CREATE TABLE experiment_revisions (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id UUID NOT NULL,
  experiment_id UUID NOT NULL,
  -- What the record said before this edit.
  before JSONB NOT NULL,
  changed TEXT[] NOT NULL,
  changed_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, experiment_id) REFERENCES experiments(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX experiment_revisions_idx ON experiment_revisions(experiment_id, id);

-- Workspaces ----------------------------------------------------------------
ALTER TABLE workspaces ADD COLUMN field TEXT CHECK (field IN ('lab', 'computational', 'clinical', 'social', 'humanities', 'engineering', 'general'));
