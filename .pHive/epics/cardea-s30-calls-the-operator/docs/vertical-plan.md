# Vertical plan
Each slice leaves the product working and is useful by itself.

1. **It calls and talks.** `s30-status-call`. Needs the line of s29 (`s29-line-stays-up`, and `s29-put-through` merged first because both change the Plivo adapter). Gate: one live call to the operator's own phone, one not answered, one that reaches voicemail.
2. **It brings back answers.** `s30-questions`, then `s30-yes-on-the-page`. Gate: a scripted agent puts in three questions over MCP, a call answers them, and the agent reads the answers; the one with an effect stays "not confirmed" until the tap.
3. **Try it without the phone.** `s30-practice`. Needs the conversation of slice 1 and, for the questions part, slice 2. It does not need a line, so it can be used while the line is being repaired.
4. **It knows when to call.** `s30-when-to-call`. Gate: a scripted week with quiet hours, a busy calendar, no answer and an urgent item.
5. **It plugs in.** `s30-job-search-questions`. Ticket systems and issue trackers need no story: their agents use the MCP tools of slice 2.
6. **A rundown becomes a draft.** `s30-rundown-new-organisation`. Waits for `s29-more-homes` and `s29-org-menu`.
7. **What waits elsewhere.** `s30-waiting-in-the-update` right after slice 1; then `s30-linked-list`, `s30-linked-in-the-call`, `s30-linked-answers-back` and `s30-linked-review-page` after slice 2. Slice 5 uses the contract of `s30-linked-list`. The plan is [linked-reviews.md](linked-reviews.md).

If the line is late, build the conversation part of story 1 first and prove it at the terminal (`cardea talk --intake`); the phone part goes on top. Slices 4 and 5 do not depend on each other.
