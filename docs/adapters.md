# Adapters

This guide grows through the foundation epic: the adapter mechanism, the descriptor, the scope and the secrets contract land with the rest of F4, and settings and memory with F5. This first piece states the conversation-safety rules every adapter must keep.

## Contact assurance

A `ContactRef` names the other party in a conversation and carries `assurance`: how sure Cardea is about who that party is.

- `claimed`: the party said who they are, or the channel offers nothing better. This is the floor.
- `carrier_attested`: the carrier vouched for the caller's number (for example a STIR/SHAKEN "A" attestation).
- `verified`: the party proved who they are through a step the channel adapter ran, such as a one-time code to a known address.

The rule: only the channel adapter sets `assurance`, never the model. It is set once, when the adapter builds the `ContactRef` from what the channel itself reports, and it is read-only after that. Nothing the other party says, no memory entry and no tool result can raise it: those arrive as origin-tagged content parts (`party`, `memory`, `tool`), and the engine exports no function that turns content into a `ContactRef` or changes its assurance.

Anything private, such as a contact's own records or a forward to a personal number, needs at least `carrier_attested`. A `claimed` contact gets only what the receptionist would tell anyone.
