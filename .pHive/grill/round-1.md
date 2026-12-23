# Grill round 1: every epic, against what runs

- **round_number:** 1
- **date:** 2026-12-16
- **ticket:** PANT-2777
- **base:** origin/dev 658cd354
- **unresolved_count:** 182 (sum of the records below; cross-cutting findings X1–X6 restate them and are not counted twice)

## Why this round

Multica showed about 250 Cardea tickets done. On 16 Dec the operator tried a real Google Meet call with a receptionist. The path that ran was scratch scripts outside the repo plus hand patches applied during the call. It:

- did not match the "Join now without camera" button;
- never heard the operator;
- greeted only one of two accounts;
- could not remove a duplicate participant and went silent when asked;
- showed no picture;
- flooded its own page with admit clicks until it was stuck.

The operator's verdict was that all of this can be scripted and tested. This round asks one question of every epic: **is there a scripted test that proves the behaviour end to end, from the operator's and the caller's side?** A done ticket without one is an open finding.

The 13 Dec grill records reported `unresolved_count: 0` because the planner answered its own questions. This round supersedes them.

## Records

| Epic | Record | Open |
|---|---|---|
| S0 foundation | `.pHive/epics/cardea-s0-foundation/docs/grill-record.md` | 9 |
| S1 conversation and calls | `.pHive/epics/cardea-s1-conversation-calls/docs/grill-record.md` | 15 |
| S2 meetings | `.pHive/epics/cardea-s2-meetings/docs/grill-record.md` | 18 |
| S3 channels | `.pHive/epics/cardea-s3-channels/docs/grill-record.md` | 8 |
| S3 memory rules | `.pHive/epics/cardea-s3-memory-rules/docs/grill-record.md` | 4 |
| S4 daily use | `.pHive/epics/cardea-s4-daily-use/docs/grill-record.md` | 14 |
| S5 caller memory | `.pHive/epics/cardea-s5-caller-memory/docs/grill-record.md` | 8 |
| S6 mail and sellers | `.pHive/epics/cardea-s6-mail-and-sellers/docs/grill-record.md` | 7 |
| S7 call quality | `.pHive/epics/cardea-s7-call-quality/docs/grill-record.md` | 6 |
| S8 install knowledge | `.pHive/epics/cardea-s8-install-knowledge/docs/grill-record.md` | 10 |
| S9 character | `.pHive/epics/cardea-s9-character/docs/grill-record.md` | 9 |
| S10 live meetings | `.pHive/epics/cardea-s10-live-meetings/docs/grill-record.md` | 19 |
| S11 install and launch | `.pHive/epics/cardea-s11-install-and-launch/docs/grill-record.md` | 22 |
| S12 app | `.pHive/epics/cardea-s12-app/docs/grill-record.md` | 10 |
| Meetings you attend (PANT-2757..2767, 2776; no epic folder yet) | `.pHive/grill/round-1-meetings-you-attend.md` | 23 |

## Cross-cutting findings

- **X1. Nothing tests the binary the operator runs.** Every end-to-end test builds the parts in one test process. The built `cardea` cannot load fakes, so no test goes clean clone → wizard → `cardea start` → a scripted call. → PANT-2778 (test provider pack), PANT-2779 (new-operator acceptance).
- **X2. A scripted model everywhere.** The real model was only tried by hand. Model-dependent safety cases never run. → PANT-2786.
- **X3. Silent failure paths.** These stay quiet and tell nobody:
  - an empty reply;
  - a failed turn;
  - a speech failure;
  - a deaf meeting;
  - a request it cannot do.

  → PANT-2780 (never silent), PANT-2804 (hearing health), PANT-2807 (refusal line and operator host controls).
- **X4. Live glue outside the repo.** The 16 Dec run used a scratch bridge, scratch page scripts, and an install script that imported `dist` internals with confirmations forced to yes (bypassing D41). → PANT-2803 (live Meet acceptance on repo code), PANT-2797 (install from a scenario file with approvals at the terminal).
- **X5. Skips pass the gate, and "done" has no proof.**
  - Browser and container checks exit 0 when skipped.
  - Story files say pending while tickets say done.
  - The first-receptionist acceptance run is "not done" while its ticket is closed.
  - The release would promise features never run live.

  → PANT-2781 (UI checks in the gate, skip is not pass), PANT-2782 (live-checks ledger and honest release gate), PANT-2783 (status and proof check).
- **X6. Wired in tests, not in the service.** Things that work only in a test:
  - booking has no event type from the wizard;
  - the one-use link has no sender;
  - the Google booking adapter is never registered;
  - the backup leaves out caller memory;
  - the seller limits run only on LinkedIn.

  → PANT-2798, PANT-2799, PANT-2791, PANT-2800.

## Tickets from this round

| Ticket | Priority | What | Blocked by |
|---|---|---|---|
| PANT-2778 | urgent | Test provider pack the built binary can load | — |
| PANT-2779 | urgent | New-operator acceptance in verify | 2778 |
| PANT-2780 | urgent | Never silent | — |
| PANT-2781 | urgent | Real-browser UI checks in the gate; skip is not pass | 2778 |
| PANT-2782 | urgent | Live-checks ledger and honest release gate | — |
| PANT-2783 | medium | Story status and proof check across epics | — |
| PANT-2784 | high | Local voice uses the wizard-built receptionist | 2778 |
| PANT-2785 | high | Live speech through stt/tts adapters | 2780 |
| PANT-2786 | high | Recorded-model tier and model-dependent safety run | — |
| PANT-2787 | medium | Live call controls from CLI and stdio MCP | 2778 |
| PANT-2788 | high | Scripted live acceptance against real providers | 2779, 2780, 2782 |
| PANT-2789 | high | Latency budget on a scripted call | 2778 |
| PANT-2790 | medium | A reviewed call becomes a failing regression test | — |
| PANT-2791 | urgent | Caller memory in backups; one install per destination | — |
| PANT-2792 | urgent | Caller-memory acceptance on the served service | 2778 |
| PANT-2793 | high | Scripted test caller and true `--caller` help | 2778 |
| PANT-2794 | high | Withhold the Mnemosyne adapter until it has spaces | — |
| PANT-2795 | high | Memory bench tied to the rules version | — |
| PANT-2796 | medium | One contact across receptionists; keep_receptionist | — |
| PANT-2797 | high | Install from a scenario file, approvals at the terminal | 2778 |
| PANT-2798 | urgent | Booking works on a wizard-made install | 2778 |
| PANT-2799 | high | Send the link and an invite from a call | 2798 |
| PANT-2800 | high | Seller limits on every channel | — |
| PANT-2801 | high | Character on camera, by name and voice | — |
| PANT-2802 | urgent | Recorded Meet page fixtures in verify | — |
| PANT-2803 | urgent | Scripted live Meet acceptance on repo code | 2802, 2782 |
| PANT-2804 | urgent | Hearing health | 2802, 2716 |
| PANT-2805 | high | Meet joiner robustness | 2802 |
| PANT-2806 | high | Greet everyone who joins | 2802 |
| PANT-2807 | high | Operator host controls; refusal line | 2802, 2776 |
| PANT-2808 | high | Wizard proofs without a model; recording never auto-answered | 2778 |
| PANT-2809 | medium | Replan the app for a trusted phone path | 2782 |
| PANT-2810 | high | Operator decisions (D41 terminal, passphrase vs D42, booking in meetings, Meet launcher) | operator |

Existing tickets updated with findings:

- PANT-2776 was rescoped and is now blocked by 2802, 2805 and 2757.
- PANT-2704 (release) is blocked by 2782.
- PANT-2684, 2716, 2719, 2705 and 2757 got comments.

## The loop

1. **Execute.** The lane builds the tickets above in blocker order: 2778 and 2802 first, because most others wait on them.
2. **Re-grill.** When every ticket raised against an epic has merged, grill that epic again (round N+1) against dev. The new record overwrites this one, and its `unresolved_count` is recorded here.
3. **Keep going.** New findings become tickets, and the loop repeats.
4. **Stop.** An epic is finished when a round finds `unresolved_count: 0` **and** every live criterion for it shows passed in `docs/live-checks.yaml`. The planner may not answer its own findings; a finding closes only with a test or an operator decision.
