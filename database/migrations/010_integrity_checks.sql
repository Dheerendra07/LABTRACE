-- Reference lists can be checked for retractions, and people can keep watch
-- over their own publications.

-- What the public registries said about a paper, shared by everyone. It holds
-- public facts only: never who asked, or in which manuscript.
CREATE TABLE registry_works (
  doi TEXT PRIMARY KEY CHECK (length(doi) <= 300),
  -- NULL when neither registry knows the DOI.
  work JSONB,
  flag TEXT CHECK (flag IN ('retracted', 'concern', 'corrected')),
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX registry_works_age_idx ON registry_works(checked_at);

-- Which paper a printed reference turned out to be. The key is a digest, so the
-- reference itself is not kept.
CREATE TABLE registry_matches (
  key CHAR(64) PRIMARY KEY,
  doi TEXT,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX registry_matches_age_idx ON registry_matches(checked_at);

-- A person's own papers. They belong to the person, not to a workspace.
CREATE TABLE publications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  doi TEXT,
  title TEXT NOT NULL,
  -- The title without spaces, case or punctuation, to recognise it again.
  title_key TEXT NOT NULL,
  authors TEXT[] NOT NULL DEFAULT '{}',
  published_year INTEGER CHECK (published_year BETWEEN 1000 AND 2200),
  venue TEXT,
  origin TEXT NOT NULL CHECK (origin IN ('orcid', 'added')),
  -- Why it was retracted, in the author's words.
  reason TEXT CHECK (length(reason) <= 2000),
  -- The worst notice its author has already seen here.
  seen_flag TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX publications_doi_idx ON publications(user_id, doi) WHERE doi IS NOT NULL;
CREATE UNIQUE INDEX publications_title_idx ON publications(user_id, title_key) WHERE doi IS NULL;
CREATE INDEX publications_watch_idx ON publications(doi) WHERE doi IS NOT NULL;

ALTER TABLE users
  ADD COLUMN orcid TEXT CHECK (orcid ~ '^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$'),
  ADD COLUMN orcid_synced_at TIMESTAMPTZ;
