-- One atomic reservation per source message. No sender or message content.
CREATE TABLE dm_receipts (ref TEXT PRIMARY KEY, expires_at INTEGER NOT NULL) STRICT;
CREATE INDEX dm_receipts_expiry ON dm_receipts(expires_at);
