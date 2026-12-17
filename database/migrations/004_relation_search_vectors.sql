-- Make research graph edges searchable as first-class RAG evidence.
ALTER TABLE research_relations
  ADD COLUMN search_vector tsvector
  GENERATED ALWAYS AS (to_tsvector('english', relation_type)) STORED;

CREATE INDEX research_relations_search_gin_idx
  ON research_relations USING GIN (search_vector);
