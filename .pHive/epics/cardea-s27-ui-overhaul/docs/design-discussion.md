# Design discussion: finish the operator UI (cardea-s27)

Second draft, after one independent grill (`grill-record.md`, 9 findings). The answers are in the table at the end.

## Goal

Somebody who opens Cardea for the first time knows what each thing is called, where to change it, and what just
happened; somebody who uses it daily reaches the thing that waits in one press.

## Proposed approach

1. **Three words, and what each means (keeps D108).** A **receptionist** is one front desk: its numbers, rules and
   knowledge. An **assistant** is who answers there: a name, a voice, a manner and a face. A **role** is what the
   assistant does there. No screen says "character" or "persona" for a part of an assistant: it says "face" and
   "manner". The helper that runs setup is "Cardea", never an assistant. The one who sits in on meetings keeps the
   assistant's own name. Nothing is renamed to a word that already means something else.
2. **Who answers** stays two settings, because they are two questions, and each has one home: who does this *role* on
   the Assistants page, who answers this *number* on the number's own card. Every other page says it in one line and
   leads there. Weekly turns move from Customize to the Assistants page.
3. **Conversations.** First a short study, then the build. The kinds have separate data and tools today, so the
   first story only groups the seven tabs under three headings (All, Waiting, Live) with the kinds one step below, and
   merges nothing. A merged list is a later story, and only if the study shows it helps. An address that names one
   item always opens that item. LinkedIn and mail are kinds like the others.
4. **Waiting** has one meaning in the whole app: what `app/approvals.tsx` and the held bookings count today, one number
   from one place, the same on Home and in Conversations.
5. **Setup.** A page opened from setup carries it in its address and shows "Back to setup". An offer counts as done when
   the thing is connected, read from the service, not from a counter in the browser.
6. **Polish.** The remaining moments, in two batches: motion only, and words with small craft.
7. **Proof.** One keyboard-only pass and one screen reader pass over the main paths, written down.

## Not in this epic

Operation names, stored fields, command names, a new design language, sounds, one press that approves everything, and
the public showcase page (its three passes wait until the repository is public).

## Risks

- Half a word change is worse than none. The word test reads the screens, the approval sentences the server writes
  and the operator docs; commands shown on a page keep their real name.
- Grouping can hide a kind. Each shows its count, and Waiting always shows its number.

## Open questions, with what happens if nobody answers

1. Are the three words right (receptionist = the desk, assistant = who answers, role = what it does)? Default: yes.
2. May Home announce the first real call once? Default: yes, one line, no show.

## Scale

Medium: one app, many screens, no new service, because the merged list is out. Planned with `--lite`: no slice plan,
no outline.

## Answers to the grill

| Finding | Answer |
|---|---|
| V1 two lists with one name, C1 against D108 | The rename is dropped. D108 stands; the screens learn to say the difference |
| V2 "job" clashes | "Job" is dropped; "role" stays. The setup helper is "Cardea" |
| H1 two settings | Both stay, one home each; weekly turns move |
| H2 not one list, U1 old addresses | Group only, merge nothing, item addresses open the item; a study first |
| H3 setup does not know | Done is read from the service; the way back is in the address |
| U2 "waiting" undefined | One count from one place |
| P1 rename stops at the screen | Approval sentences and docs are in the word test; commands are not renamed |
