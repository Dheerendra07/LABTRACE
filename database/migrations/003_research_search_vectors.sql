-- Generated full-text vectors and GIN indexes for canonical PostgreSQL RAG.
-- Keep these vectors derived from canonical text columns; do not accept client-supplied search vectors.

ALTER TABLE document_chunks
  ADD COLUMN search_vector tsvector
  GENERATED ALWAYS AS (to_tsvector('english', content)) STORED;

ALTER TABLE experiments
  ADD COLUMN search_vector tsvector
  GENERATED ALWAYS AS (
    to_tsvector(
      'english',
      coalesce(title, '') || ' ' ||
      coalesce(hypothesis, '') || ' ' ||
      coalesce(method_summary, '') || ' ' ||
      coalesce(outcome_status, '')
    )
  ) STORED;

ALTER TABLE findings
  ADD COLUMN search_vector tsvector
  GENERATED ALWAYS AS (
    to_tsvector('english', coalesce(statement, '') || ' ' || coalesce(status, '') || ' ' || coalesce(source_kind, ''))
  ) STORED;

CREATE INDEX document_chunks_search_gin_idx
  ON document_chunks USING GIN (search_vector);

CREATE INDEX experiments_search_gin_idx
  ON experiments USING GIN (search_vector);

CREATE INDEX findings_search_gin_idx
  ON findings USING GIN (search_vector);

ALTER TABLE research_entities
  ADD COLUMN search_vector tsvector
  GENERATED ALWAYS AS (
    to_tsvector('english', coalesce(entity_type, '') || ' ' || coalesce(canonical_name, ''))
  ) STORED;

CREATE INDEX research_entities_search_gin_idx
  ON research_entities USING GIN (search_vector);
