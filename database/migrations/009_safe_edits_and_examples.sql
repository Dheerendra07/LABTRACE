-- Two people can edit the same record without silently losing work, limits
-- survive a restart, and a workspace can be marked as the guided example.

-- Goes up with every change, so a save can say which state it was based on.
ALTER TABLE experiments ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE findings ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;

-- Fictional content someone can explore; labelled as such everywhere.
ALTER TABLE workspaces ADD COLUMN is_example BOOLEAN NOT NULL DEFAULT FALSE;

-- Counters for sign-in attempts and costly actions. Keys are digests.
CREATE TABLE rate_limits (
  key CHAR(64) PRIMARY KEY,
  hits INTEGER NOT NULL,
  resets_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX rate_limits_resets_idx ON rate_limits(resets_at);
CREATE INDEX user_sessions_expiry_idx ON user_sessions(expires_at);
