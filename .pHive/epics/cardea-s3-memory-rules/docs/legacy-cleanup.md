# PANT-2517 after 0.1.0

On built-in adapter open, finish M5.11 before removing copied entries. Check both upgrade paths, graph and exact reads, bytes in SQLite and its log, and unrelated adapter data. Run scripts/gate-summary.

The copy marker alone cannot identify individual records. Current writes use the same slots and the engine reads them directly. Link copied slots to their graph nodes for exact reads, with cascading deletion, and leave unmatched slots alone. Never rerun deletion over later writes. Commit a pending checkpoint with deletion so an interrupted log wipe can resume. Keep install memory and caller projection separate.
