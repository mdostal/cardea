# What exists for respecting a date (PANT-4100)

Read in the code on 29 December 2026 (dev at `5f036b156`).

| Piece | Where | What it gives |
|---|---|---|
| Outreach lists | `dispatch/service.ts` | People worked one by one, with a first message and follow-ups; skip reasons, `opted_out` among them |
| Outreach by phone | `dispatch/calls.ts` | A call driver; key 9 opts out |
| Answers that wait for a yes | `replies/service.ts`, `replies/store.ts` | Held replies; `replies.approve` sends |
| Staying out of a thread | `replies/outreach.ts` | A person marked as handled by another tool |
| Mail about bookings | `booking/email.ts`, `booking/session.ts` | Sent when the person books |
| Daily brief and pushes | `brief/daily.ts`, `push/notify.ts` | Where a reminder can appear; a push holds only a kind and an id |
| Who a person is | `contracts/contact.ts`, `contact_links` | One id per channel address; links only after pairing |
| Memory of callers | `install/memory.db` | Belongs to the install, shared by its receptionists |
| Dates in speech | `screening/free-times.ts` | Named days for free times, checked in code |
| Reminders | none | The internal assistant is told: "There is no timer behind you" |

Missing: a stored reminder, one check before anything goes out, a date taken from words.
