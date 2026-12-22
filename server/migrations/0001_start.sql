-- Times are seconds since 1970.

CREATE TABLE uploads (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  login TEXT NOT NULL,
  -- Keyed hash, removed after a day.
  address TEXT,
  created INTEGER NOT NULL,
  -- When the check was asked for. It has to answer within 20 minutes.
  started INTEGER NOT NULL,
  -- Number of the run of check-upload.yml that has to answer.
  run_id INTEGER,
  -- Whether it counts for the total of all accounts.
  counted INTEGER NOT NULL DEFAULT 1,
  -- As in docs/API.md, and `receiving` while the file is on its way.
  status TEXT NOT NULL,
  message TEXT,
  -- Hidden from its author. The row stays, because it still counts.
  deleted INTEGER NOT NULL DEFAULT 0,

  size INTEGER NOT NULL,
  has_file INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT,
  mod_id TEXT,
  mod_author TEXT,
  version TEXT,
  result TEXT,

  -- Publishing. The flags are set before GitHub is asked, so that nothing it did is forgotten if the
  -- answer gets lost.
  confirmed INTEGER,
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  tries INTEGER NOT NULL DEFAULT 0,
  next_try INTEGER NOT NULL DEFAULT 0,
  -- 0 means that there may be one, but its number is not known.
  release_id INTEGER,
  released INTEGER NOT NULL DEFAULT 0,
  branched INTEGER NOT NULL DEFAULT 0,
  commit_sha TEXT,
  pull_number INTEGER,
  -- What was made on GitHub has to be removed again.
  cleaning INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE INDEX uploads_by_user ON uploads (user_id, created);
CREATE INDEX uploads_by_address ON uploads (address, created);
CREATE INDEX uploads_by_time ON uploads (created);
CREATE INDEX uploads_by_status ON uploads (status);
CREATE INDEX uploads_by_mod ON uploads (mod_id);

-- Files that were made to do harm, and who sent them.
CREATE TABLE blocked (
  upload TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  -- Set by a maintainer. The file stays refused, but it does not count against the account any more.
  forgiven INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE INDEX blocked_by_user ON blocked (user_id);
CREATE INDEX blocked_by_size ON blocked (size);
CREATE INDEX blocked_by_hash ON blocked (sha256);

CREATE TABLE sign_ins (
  -- Hash of the random state. Each one works once.
  state TEXT PRIMARY KEY,
  address TEXT NOT NULL,
  at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE INDEX sign_ins_by_address ON sign_ins (address, at);
CREATE INDEX sign_ins_by_time ON sign_ins (at);
