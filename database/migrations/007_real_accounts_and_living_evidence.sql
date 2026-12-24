-- Open accounts, one private workspace per person, durable originals,
-- revisable findings, answer receipts and a tamper-evident activity log.

-- Accounts ------------------------------------------------------------------
ALTER TABLE users
  ADD COLUMN recovery_hash CHAR(64),
  ADD COLUMN failed_logins INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN locked_until TIMESTAMPTZ,
  ADD COLUMN last_login_at TIMESTAMPTZ;

ALTER TABLE user_sessions
  ADD COLUMN workspace_id UUID REFERENCES workspaces(id) ON DELETE SET NULL,
  ADD COLUMN device_label TEXT;

-- An account can be deleted without being blocked by invitations it touched.
ALTER TABLE workspace_invitations
  DROP CONSTRAINT workspace_invitations_created_by_fkey,
  ADD CONSTRAINT workspace_invitations_created_by_fkey
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE,
  DROP CONSTRAINT workspace_invitations_accepted_by_fkey,
  ADD CONSTRAINT workspace_invitations_accepted_by_fkey
    FOREIGN KEY (accepted_by) REFERENCES users(id) ON DELETE SET NULL;

-- Durable originals: container disks are wiped on every deploy ---------------
CREATE TABLE source_files (
  workspace_id UUID NOT NULL,
  document_version_id UUID PRIMARY KEY,
  content BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, document_version_id)
    REFERENCES document_versions(workspace_id, id) ON DELETE CASCADE
);
-- PDFs are already compressed; skip a pointless second compression pass.
ALTER TABLE source_files ALTER COLUMN content SET STORAGE EXTERNAL;

ALTER TABLE document_versions
  ADD COLUMN page_count INTEGER,
  ADD COLUMN semantic_indexed_at TIMESTAMPTZ;
CREATE INDEX document_versions_document_idx ON document_versions(document_id, version_number DESC);
CREATE INDEX document_versions_sha_idx ON document_versions(workspace_id, sha256);

-- Experiments: lessons, tags and repeat lineage ------------------------------
ALTER TABLE experiments
  ADD COLUMN learnings TEXT,
  ADD COLUMN tags TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN parent_experiment_id UUID,
  ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD CONSTRAINT experiments_parent_fk FOREIGN KEY (parent_experiment_id)
    REFERENCES experiments(id) ON DELETE SET NULL;
UPDATE experiments SET updated_at = created_at;

DROP INDEX experiments_search_gin_idx;
ALTER TABLE experiments DROP COLUMN search_vector;
ALTER TABLE experiments
  ADD COLUMN search_vector tsvector GENERATED ALWAYS AS (
    to_tsvector('english',
      coalesce(title, '') || ' ' || coalesce(hypothesis, '') || ' ' ||
      coalesce(method_summary, '') || ' ' || coalesce(learnings, '') || ' ' ||
      coalesce(outcome_status, ''))
  ) STORED;
CREATE INDEX experiments_search_gin_idx ON experiments USING GIN (search_vector);

-- Findings: reviewable, with experiments as first-class evidence -------------
ALTER TABLE findings ADD COLUMN reviewed_at TIMESTAMPTZ;

CREATE TABLE finding_experiments (
  workspace_id UUID NOT NULL,
  finding_id UUID NOT NULL,
  experiment_id UUID NOT NULL,
  evidence_role TEXT NOT NULL CHECK (evidence_role IN ('supports', 'contradicts', 'context')),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (finding_id, experiment_id),
  FOREIGN KEY (workspace_id, finding_id) REFERENCES findings(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, experiment_id) REFERENCES experiments(workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE finding_status_history (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id UUID NOT NULL,
  finding_id UUID NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL,
  reason TEXT,
  changed_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, finding_id) REFERENCES findings(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX finding_status_history_idx ON finding_status_history(finding_id, id);

CREATE TABLE conflict_dismissals (
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  left_id UUID NOT NULL,
  right_id UUID NOT NULL,
  dismissed_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, left_id, right_id)
);

-- Answers are saved with the exact evidence they were built from -------------
CREATE TABLE research_answers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  asked_by UUID,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('ai', 'extractive')),
  model TEXT,
  evidence JSONB NOT NULL,
  grounding JSONB,
  receipt_sha256 CHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX research_answers_workspace_idx ON research_answers(workspace_id, created_at DESC);

-- Hash-chained activity log --------------------------------------------------
-- Each entry commits to the one before it, so an edited, removed or reordered
-- row breaks verification from that point on.
ALTER TABLE audit_events
  ADD COLUMN chain_seq BIGINT,
  ADD COLUMN prev_hash CHAR(64),
  ADD COLUMN event_hash CHAR(64);

CREATE FUNCTION audit_event_digest(e audit_events) RETURNS CHAR(64)
LANGUAGE sql STABLE AS $$
  SELECT encode(sha256(convert_to(jsonb_build_array(
    e.workspace_id, e.chain_seq, e.prev_hash, e.actor_user_id, e.action,
    e.resource_type, e.resource_id, e.metadata,
    extract(epoch FROM e.created_at)::text
  )::text, 'UTF8')), 'hex')::char(64)
$$;

CREATE FUNCTION audit_events_chain() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE last_row RECORD;
BEGIN
  -- One writer per workspace at a time; held until the transaction ends.
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.workspace_id::text, 7001));
  SELECT chain_seq, event_hash INTO last_row FROM audit_events
    WHERE workspace_id = NEW.workspace_id AND chain_seq IS NOT NULL
    ORDER BY chain_seq DESC LIMIT 1;
  NEW.chain_seq := coalesce(last_row.chain_seq, 0) + 1;
  NEW.prev_hash := coalesce(last_row.event_hash, repeat('0', 64));
  NEW.event_hash := audit_event_digest(NEW);
  RETURN NEW;
END $$;

-- Bring entries written before this migration into the chain.
DO $$
DECLARE r audit_events; prev CHAR(64); seq BIGINT; ws UUID;
BEGIN
  FOR r IN SELECT * FROM audit_events ORDER BY workspace_id, id LOOP
    IF ws IS DISTINCT FROM r.workspace_id THEN
      ws := r.workspace_id; seq := 0; prev := repeat('0', 64);
    END IF;
    seq := seq + 1;
    r.chain_seq := seq; r.prev_hash := prev;
    prev := audit_event_digest(r);
    UPDATE audit_events SET chain_seq = seq, prev_hash = r.prev_hash, event_hash = prev WHERE id = r.id;
  END LOOP;
END $$;

ALTER TABLE audit_events
  ALTER COLUMN chain_seq SET NOT NULL,
  ALTER COLUMN prev_hash SET NOT NULL,
  ALTER COLUMN event_hash SET NOT NULL;
CREATE UNIQUE INDEX audit_events_chain_idx ON audit_events(workspace_id, chain_seq);
CREATE TRIGGER audit_events_chain_trg BEFORE INSERT ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_chain();
