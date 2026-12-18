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

## Review boundaries and checks

- A new extraction must preserve reviewed rows. A meeting deletion must remove its review data.
- Check transitive matches by author, email and personal LinkedIn. Shared companies do not identify people.
- Check a 16-author import, malicious instructions, false ownership, fabricated model fields,
  transcript attribution, contact matching and the untrusted API and MCP envelopes offline.
