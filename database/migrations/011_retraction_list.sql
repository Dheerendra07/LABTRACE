-- The open Retraction Watch list, kept here so that a reference printed without
-- a DOI can still be compared with every known retraction, in milliseconds.
CREATE TABLE retraction_records (
  id BIGINT PRIMARY KEY,
  doi TEXT,
  title TEXT NOT NULL,
  -- The first letters of the title, without spaces or punctuation. NULL when a title is too short to be told apart.
  head TEXT,
  authors TEXT[] NOT NULL DEFAULT '{}',
  published_year INTEGER,
  venue TEXT,
  nature TEXT NOT NULL,
  noticed_on DATE,
  notice_doi TEXT,
  digest TEXT NOT NULL
);
CREATE INDEX retraction_records_head_idx ON retraction_records(head) WHERE head IS NOT NULL;
CREATE INDEX retraction_records_doi_idx ON retraction_records(doi) WHERE doi IS NOT NULL;

-- When a public data set was last fetched. Claiming a row keeps two servers from fetching it at once.
CREATE TABLE data_syncs (
  name TEXT PRIMARY KEY,
  -- The last complete fetch.
  synced_at TIMESTAMPTZ,
  -- Nobody else tries before this.
  next_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  etag TEXT
);
