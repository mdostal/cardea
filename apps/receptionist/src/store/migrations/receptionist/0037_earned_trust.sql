-- Capture the decision for this exact message before the next turn replaces it.
ALTER TABLE held_replies ADD COLUMN route TEXT;
ALTER TABLE held_replies ADD COLUMN reply_kind TEXT;
ALTER TABLE held_replies ADD COLUMN automatic INTEGER NOT NULL DEFAULT 0;

CREATE TABLE reply_trust (
  route TEXT NOT NULL, kind TEXT NOT NULL,
  approved INTEGER NOT NULL DEFAULT 0, edited INTEGER NOT NULL DEFAULT 0,
  dropped INTEGER NOT NULL DEFAULT 0, clean INTEGER NOT NULL DEFAULT 0,
  promoted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(route,kind)
) STRICT;

-- One terminal transition per draft, including expiry and external mailbox reconciliation.
CREATE TRIGGER reply_outcome AFTER UPDATE OF state ON held_replies
WHEN OLD.state IN ('held','sending') AND NEW.state IN ('sent','dropped')
 AND NEW.route IS NOT NULL AND NEW.reply_kind IS NOT NULL AND NEW.automatic=0
BEGIN
  INSERT INTO reply_trust(route,kind,approved,edited,dropped,clean)
  VALUES(NEW.route,NEW.reply_kind,
    NEW.state='sent' AND NEW.sent_text IS NEW.draft_text,
    NEW.state='sent' AND NEW.sent_text IS NOT NEW.draft_text,
    NEW.state='dropped',
    NEW.state='sent' AND NEW.sent_text IS NEW.draft_text)
  ON CONFLICT(route,kind) DO UPDATE SET
    approved=approved+excluded.approved, edited=edited+excluded.edited,
    dropped=dropped+excluded.dropped,
    clean=CASE WHEN excluded.clean THEN clean+1 ELSE 0 END;
END;

CREATE TABLE daily_routes (
  day TEXT NOT NULL, route TEXT NOT NULL, total INTEGER NOT NULL,
  PRIMARY KEY(day,route)
) STRICT;
CREATE TABLE daily_notices (day TEXT PRIMARY KEY) STRICT;
