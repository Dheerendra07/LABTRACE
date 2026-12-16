-- LABTRACE initial relational model.
-- Apply only after enabling pgvector on the target PostgreSQL instance.
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE workspaces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 160),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE workspace_members (
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'researcher', 'viewer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);

CREATE TABLE documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  document_type TEXT NOT NULL CHECK (document_type IN ('paper', 'dataset', 'lab_note', 'experiment_log', 'other')),
  source_uri TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);

CREATE TABLE document_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  document_id UUID NOT NULL,
  version_number INTEGER NOT NULL CHECK (version_number > 0),
  sha256 CHAR(64) NOT NULL,
  storage_key TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size BIGINT NOT NULL CHECK (byte_size >= 0),
  license_label TEXT,
  ingested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, document_id) REFERENCES documents(workspace_id, id) ON DELETE CASCADE,
  UNIQUE (document_id, version_number),
  UNIQUE (workspace_id, id)
);

CREATE TABLE document_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  document_version_id UUID NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  page_start INTEGER,
  page_end INTEGER,
  section_path TEXT[] NOT NULL DEFAULT '{}',
  content TEXT NOT NULL,
  content_sha256 CHAR(64) NOT NULL,
  token_count INTEGER,
  embedding vector(1536),
  embedding_model TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, document_version_id) REFERENCES document_versions(workspace_id, id) ON DELETE CASCADE,
  CHECK (page_start IS NULL OR page_start > 0),
  CHECK (page_end IS NULL OR page_end >= page_start),
  UNIQUE (document_version_id, ordinal)
);

CREATE INDEX document_chunks_workspace_idx ON document_chunks(workspace_id);
CREATE INDEX document_chunks_embedding_idx ON document_chunks USING hnsw (embedding vector_cosine_ops);

CREATE TABLE research_entities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('question', 'hypothesis', 'method', 'dataset', 'model', 'metric', 'researcher', 'code_version')),
  canonical_name TEXT NOT NULL,
  attributes JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);

CREATE TABLE research_relations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  source_entity_id UUID NOT NULL,
  relation_type TEXT NOT NULL,
  target_entity_id UUID NOT NULL,
  evidence_chunk_id UUID,
  confidence NUMERIC(4,3) CHECK (confidence BETWEEN 0 AND 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, source_entity_id) REFERENCES research_entities(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, target_entity_id) REFERENCES research_entities(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, evidence_chunk_id) REFERENCES document_chunks(workspace_id, id) ON DELETE RESTRICT,
  CHECK (source_entity_id <> target_entity_id)
);

CREATE TABLE findings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  statement TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('supported', 'contradicted', 'inconclusive', 'unknown')),
  source_kind TEXT NOT NULL CHECK (source_kind IN ('paper', 'experiment', 'researcher_note', 'system_synthesis')),
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);

CREATE TABLE finding_evidence (
  workspace_id UUID NOT NULL,
  finding_id UUID NOT NULL,
  chunk_id UUID NOT NULL,
  evidence_role TEXT NOT NULL CHECK (evidence_role IN ('supports', 'contradicts', 'context')),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (finding_id, chunk_id, evidence_role),
  FOREIGN KEY (workspace_id, finding_id) REFERENCES findings(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, chunk_id) REFERENCES document_chunks(workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE experiments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  hypothesis TEXT,
  method_summary TEXT,
  outcome_status TEXT NOT NULL CHECK (outcome_status IN ('succeeded', 'failed', 'inconclusive', 'not_run')),
  metrics JSONB NOT NULL DEFAULT '{}',
  environment JSONB NOT NULL DEFAULT '{}',
  is_synthetic BOOLEAN NOT NULL DEFAULT false,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);

CREATE TABLE audit_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  actor_user_id UUID,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id UUID,
  metadata JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX documents_workspace_created_idx ON documents(workspace_id, created_at DESC);
CREATE INDEX findings_workspace_status_idx ON findings(workspace_id, status);
CREATE INDEX experiments_workspace_created_idx ON experiments(workspace_id, created_at DESC);
CREATE INDEX audit_events_workspace_created_idx ON audit_events(workspace_id, created_at DESC);
