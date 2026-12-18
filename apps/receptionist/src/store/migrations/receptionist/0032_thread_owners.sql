-- Who answers a mail thread (PANT-2937, plan G24): Cardea, another tool, or the operator, per
-- connection and thread. A thread with no row is Cardea's to draft for. `announced` is the owner last
-- published as `thread.owner_changed` on the thread's session.
CREATE TABLE thread_owners (
  connection TEXT NOT NULL,
  thread TEXT NOT NULL,
  owner TEXT NOT NULL CHECK(owner IN ('cardea','other_tool','operator')),
  set_by TEXT NOT NULL CHECK(set_by IN ('detected','operator','dispatch')),
  changed_at TEXT NOT NULL,
  announced TEXT CHECK(announced IS NULL OR announced IN ('cardea','other_tool','operator')),
  PRIMARY KEY(connection, thread)
) STRICT;
