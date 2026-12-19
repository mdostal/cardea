# Review meeting contacts (PANT-2759)

Run `cardea meetings contacts extract <slug> <meeting>` after importing chat or ending a call.
Confirm to send message text to the configured model. Cardea takes only labelled party turns
and chat, keeps speaker labels out of model input and accepts only quotes from the same message.
Email, phone, LinkedIn and website extraction runs locally even without a model. National numbers
need the receptionist's channel number for a country. A display name or address is a claim,
never proof of identity. Check the cited chat id or call id and turn before approving.

Use `meetings contacts list <slug> <meeting>` to see drafts and possible contact updates.
Run `approve` or `reject` with the same arguments followed by the row id.
Use `edit <slug> <meeting> <row> <field> --from <file>` to correct a value.
An edit returns the row to draft. Approval records a decision only. No contact is written or sent.

## The contacts outbox (PANT-2884)

When the receptionist has a contact book chosen (`contacts_sink`), extraction also holds one
`ContactProposal` per person the review has not rejected in the contacts outbox, as `waiting`. Nothing
leaves Cardea until the operator sends it with `cardea contacts outbox send` and approves that at the
terminal. A meeting's proposals are always held, even with `contacts_sink.auto_send` on.

- `source` is `kind: meeting`, the meeting id as `ref`, the meeting start as `at` and, while the
  service runs, a `link` to the meeting in the operator UI. The contact id is stable per person and
  meeting and never comes from a chat name or address.
- Everything else sits in `untrusted`: name, emails, phones, LinkedIn and website handles, company,
  role, the person's own intro as `summary`, `met.where` (platform and invitation title) and `intro`
  when someone in chat or on the call introduced them ("let me introduce Celeste to Bram"). A line
  that reads like an instruction introduces nobody, and an introduction never adds a person.
- Rejecting a row drops what waits for that person. Approving or editing it holds the details the
  review has now, which brings back a dropped person. A person already sent with those same details
  stays sent. Running `extract` again offers whatever a failure left out, and never brings back a
  rejected person.
- Invitation attendees are not offered. Cardea does not store guest addresses from an invitation.
  Only people the chat and the labelled transcript name are offered.
- With no contact book chosen, or `contacts_sink.none`, nothing is held.
- A proposal expires with its sources. When the `meetings.keep_days` purge or an organiser erase deletes
  the meeting, or a transcript erase deletes the turns a person came from, the retention sweep and the
  erase remove that person's outbox row in whatever state it is. A row already `sent` is removed too:
  the contact book keeps the record the operator approved, and Cardea keeps no copy of it. Erase that
  record in the contact book itself.
- Erasing a person by email reaches the meetings that stay too. Their review row (found by its email),
  every chat line and labelled turn in that meeting written by the author it came from (compared as
  extraction compares authors), and any line that holds the whole address are deleted, and their outbox
  row goes in whatever state it is. A longer address that contains theirs, such as `dana.avery@` for
  `avery@`, belongs to a different person and stays. A later `extract` of that meeting has nothing left
  to propose them from. The lines are counted as `messages` and `turns` in the erase.

## Review boundaries and checks

- A new extraction must preserve reviewed rows. A meeting deletion must remove its review data.
- Check transitive matches by author, email and personal LinkedIn. Shared companies do not identify people.
- Check a 16-author import, malicious instructions, false ownership, fabricated model fields,
  transcript attribution, contact matching and the untrusted API and MCP envelopes offline.
