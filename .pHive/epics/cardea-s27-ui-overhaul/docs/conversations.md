# PANT-3616 · What each screen holds

| Address | Records and tools |
| --- | --- |
| /calls | Finished conversations across channels, with outcome and date filters, plus active sessions pinned above them. Each record opens its own transcript. |
| /live | Sessions from the event stream. Switch sessions, follow the transcript and take over. A link can select one session. |
| /messages | Messages taken for the operator. A link selects one card. Marking it read updates the unread count. |
| /meetings | Invitations grouped by state. Join by hand, review a hold, open details or import chat. |
| /inbox | Mail threads by lane with draft and quarantine actions. Held booking cards also live here and have their own notice links. |
| /replies | Held drafts across channels. Edit, approve or discard one. These drafts do not contribute to the Home count. |
| /linkedin | Paste a message and copy a draft for manual sending. There is no LinkedIn login or list to count. |

## Navigation decisions

All opens the existing history and offers each kind below it. Keep the manual tools available even on a new desk.
Offer Mail threads when channels.list reports Gmail or IMAP. Never gate a route on that read. A booking notice
must work even without mail. Waiting opens the existing approval and held booking controls with the same count as
Home. Live keeps its session switcher. Do not fetch every private list just to populate badges. Use the shared
waiting and unread counts. Separate lists preserve each operation's paging, permissions and marked outside text.

Check the headings at 390 px, switch between groups, open item links directly and test with and without mail.
