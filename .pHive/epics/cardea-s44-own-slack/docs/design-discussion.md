# Drafts for the operator's own Slack

Plan for the operator, 29 December 2026. The operator said yes to reading and drafting; never sending.
Second version, after the grill (`grill-record.md`, answers at the end). The second version has not been grilled again.

## Goal

Messages to the operator in their own Slack get a draft they can copy. Cardea cannot send it, and what one workspace says stays with one assistant.

## What is there

- A Slack bot people write to. It cannot see the operator's own messages.
- Held replies, the watching and drafting modes, and "somebody already answered" exist for mail. LinkedIn has paste in, draft out.
- Several connections per assistant are possible. Nothing stops two assistants from taking the same workspace.
- The wall between companies is the install. Inside one install knowledge levels decide.

## The parts

The order is connect, walls, read, keep, draft: the walls stand before the first message is read.

1. **Connect.** A connection of its own beside the bot. The rights are to read; without the right to write, Slack itself refuses a message from
   Cardea. A draft therefore cannot be put into Slack's own message box; it is copied from Cardea.
2. **Read.** Direct messages and ticked channels, from the moment of the connection on. For a draft a few older ones are looked at and not kept.
3. **Draft.** After the last messages of the conversation were read; never when the operator has answered.
4. **Walls.** One workspace, one assistant. Splitting one workspace by channel between assistants is left out until somebody needs it. A second
   company is a second install.

Which assistants: the one that answers the events company's phone, in that company's own install; an internal and personal one between the operator
and clients; one for buying. What the last one is for is being asked. The build does not depend on it.

## Risks

- **Other people's words.** Colleagues and clients did not choose this. Only ticked channels, nothing older, and forgetting works as for calls.
  A workspace owner may have to allow the app, and a client's workspace may forbid it.
- **An assistant that speaks to the public must not know it.** Slack knowledge is internal and never reaches a phone caller.
- **Slack's limits on reading history** for apps outside its directory are strict. Events are used, and history only to fill a gap.
- **Nobody's level is known in Slack.** So only people the operator marked as internal count as internal; with anybody else, only public knowledge is used.

## Questions for the operator, with defaults

1. Channels too, or only direct messages? Default: direct messages, and channels one by one.
2. How long are the messages kept? Default: thirty days, drafts seven.
3. What is the third assistant for? Being asked.

## Checked by

A test workspace of our own with two made-up people. No real workspace before the operator says so.

## Answers to the grill

| Finding | Answer |
|---|---|
| G1 | Older messages are read for a draft and not kept |
| G2 | Nothing from Slack enters the memory the install shares |
| G3 | Per workspace; per channel later if needed. A bot there stays separate |
| G4 | Cardea's own notes are left out |
| G5 | The refusal is for the user token only |
| G6 | Drafting here switches on nothing else; a draft cannot be approved for sending |
| G7 | A person approves connecting, switching on and each channel |
| G8 | "Not kept, logged or given to a model", and the page says so; threads and groups follow their conversation |
| G9 | Walls come before reading |
| G10 | Internal only if marked; otherwise public knowledge |
| G11 | A right of its own for API clients |
| G12 | New story `s44-keep`; the wizard names the model provider |
| G13 | One rule: asks something, one draft per burst, within a minute |
| G14 | The wizard says it; shared channels are marked |
