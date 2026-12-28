# Grill record: cardea-s31-launch

**Draft under review:** first version of `docs/design-discussion.md`, 27 December 2026
**round_number:** 1
**reviewer:** the author, as a hostile reader; no independent review has been made
**unresolved_count:** 9 at the time of the grill; all answered in section 7 of the design

## Vocabulary mismatches
- **V1 (medium)** "Release" is the merge to `main`, the tag and the signed archive. Question: which one does `scripts/install` wait for?

## Hidden assumptions
- **H1 (high)** The app and the version it installs are the same. The script fetches from a branch. Question: what stops an old app from running new steps?
- **H2 (high)** A downloaded app can write beside itself. macOS runs it from a read-only copy. Question: where does it work?
- **H3 (medium)** The demo's content policy comes from headers Cardea sends; GitHub Pages sends none of ours. Question: what protects the page there?
- **H4 (medium)** The build on the person's computer is quick. It is several minutes and many small files. Question: what does the person see meanwhile, and on a full disk?

## Unresolved tensions
- **T1 (high)** f04 is called solved by the installer, while an unsigned app meets a security warning that many people will obey. Question: who shows that non-technical people get through?
- **T2 (high)** The README tells people to run a line that fails until two later steps have happened. Question: what does it say in between?

## Convention violations
- **C1 (medium)** Announcements and the tools page name the operator and their company (D60). Question: where do they live?

## Posture mismatches
- **P1 (low)** A launch page invites a "hosted version" button. Question: does Cardea offer one? (D8 says no.)
