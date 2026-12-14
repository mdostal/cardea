# Handoff of epic 4: text channels and other agents

The epic `cardea-s3-channels` makes one receptionist reachable in Slack, Telegram, Discord and by other agents, beside its phone, with one memory for a person on all of them. This page says what is done, how each part was checked, and what nobody has checked yet. To use it, start with [first-receptionist.md](first-receptionist.md#5-add-a-text-channel); [channels.md](channels.md) and [a2a.md](a2a.md) are the reference.

**Every check listed here ran against fakes.** Slack's and Discord's own clients were also run against a server on loopback that speaks their protocol. No message has been sent through a real account of any platform.

## What shipped, and the evidence

The left column is the epic's `done_when`, sentence by sentence. Test files are under `apps/`.

| Promise | Evidence |
|---|---|
| One receptionist runs its phone channel, three text channels (Slack and two more) and A2A side by side. | `receptionist/test/acceptance/channels.test.ts` (all five at once, one record for each conversation, all closed when the service stops) |
| The message kind of the channel contract is frozen after all of them pass one conformance suite. | `receptionist/test/conformance/message-channel.test.ts`, `receptionist/test/contracts/message-channel-frozen.test.ts` |
| A new channel serves only the operator until a person approves guests. | `receptionist/test/acceptance/channels-approvals.test.ts`, `receptionist/test/acceptance/channels.test.ts` |
| A text identity and a phone number become one contact only by an approved operator command or a pairing code proved on both channels, never by content, and a linked contact has one memory across voice and text. | `receptionist/test/acceptance/channels.test.ts`, `receptionist/test/acceptance/channels-isolation.test.ts`, the tests in `receptionist/test/channels/pairing` and `receptionist/test/channels/shared-memory` |
| Another agent can talk to a receptionist over A2A under that receptionist's own public route with its own token, held like a caller. | `receptionist/test/acceptance/channels.test.ts`, `receptionist/test/acceptance/channels-safety.test.ts`, the tests in `receptionist/test/adapters/channel/a2a` |
| Every operation is on the CLI, the API and MCP. | `receptionist/test/control/parity.test.ts`, `receptionist/test/acceptance/channels-docs.test.ts` (each is in [control-surfaces.md](control-surfaces.md#channels)) |
| The email presentation study is written and waits for the operator's decision. | Not done. See [Open decisions](#open-decisions). |
| The acceptance story is green with scripts/verify ending VERIFY OK. | The pull request of PANT-2419 carries the last line of `scripts/verify`. |
| Then dev -> main. | Not done: the release follows the operator's first real call ([first-receptionist.md](first-receptionist.md#the-acceptance-run)). |

Also checked over the whole run: nothing the platforms gave us, no agent's token and no pairing code is in a log, an event, a record, an answer or a file other than `secrets.env` (`receptionist/test/acceptance/channels-secrets.test.ts`); and the operator UI shows a text conversation like a call and can take it over (`operator-ui/test/live/text-session.test.tsx`).

**Erasing a person.** `contacts forget` (PANT-2379) calls the link store's `removeForContact`, so a person who is erased loses the links of their chat accounts too. The next conversation of such an account starts as a stranger's (`receptionist/test/acceptance/channels-erase.test.ts`). Any later operation that erases a person must call it as well.

## What the acceptance run found

- **A text conversation could not be taken over in the running service.** The takeover operations worked on a text channel in their own tests, but `cardea start` did not give them a way to send a line there, so the operator could only stop the recording. The service now passes each channel's own send to them.
- **Slack in socket mode opened a public route it never used.** The channel needs no address, and [channels.md](channels.md#modes) says so. A public route is now made only for a channel that takes requests.
- **The live view did not say which text channel a conversation was on.** It does now, and so does the top line of the call list.

Found right after it: a channel whose sign-in the platform refused was shown as `running`, and the commands said `not_started` of every channel, because the channels run in another process (PANT-2522). Both now say what the service sees.

One more was found while the adapters were built: Slack's socket mode, and the first version of Discord, reported `running` and dropped every message (PANT-2520). Their tests had replaced the platform's own client. Both now have a test that runs that client against a server on loopback.

## Adapters that passed

All pass the same suite, `receptionist/test/conformance/message-channel.test.ts`.

| Adapter | Connection | Public address |
|---|---|---|
| `channel.slack` | Socket mode by default; webhooks by a setting | Only for webhooks |
| `channel.telegram` | Long polling | None |
| `channel.discord` | One gateway connection | None |
| `channel.a2a` | JSON-RPC requests from other agents | Always |
| `channel.console` and the scripted adapter | This machine, for trying things out and for tests | None |

## Replaced or not shipped

- Nothing was replaced: Slack, Telegram and Discord passed their package checks, so no other platform was needed.
- The gateway listener of `@chat-adapter/discord` is not used. It asks for the privileged right to read every message of a server, and it is made to run for minutes at a time. The adapter opens the gateway itself with two ordinary intents.
- The socket handling of `@chat-adapter/slack` is not used either. Cardea drives `@slack/socket-mode` itself, so that the loop that connects, reports and reconnects is the one the tests run.
- The persona panel of the email study has not been run, and no email channel exists.

## Package checks

Each was checked when its story was built: name, exact version, licence, and that it installs with `npm ci --ignore-scripts` and has no install script of its own.

| Package | Version | Licence | Evidence |
|---|---|---|---|
| `chat`, `@chat-adapter/slack`, `@chat-adapter/state-memory` | 4.48.0 | MIT | Pull request 148 |
| `@slack/socket-mode` | 2.0.7 | MIT | Pull request 163 |
| `@chat-adapter/telegram` | 4.48.0 | MIT | Pull request 160 |
| `@chat-adapter/discord` | 4.48.0 | MIT | Pull request 162 |
| `@a2a-js/sdk` | 1.3.0 | Apache-2.0 | Pull request 155 |

The packages of the Chat SDK are pinned to one version and change together. Only `adapters/channel/chat-sdk/` may import them, and only `adapters/channel/a2a/` the A2A SDK; a boundary test holds both.

## Not verified by tests

The operator can run these when the account exists; the wizard of each channel prints how to get its secrets. Results so far: none.

| Part | What to check |
|---|---|
| Slack | Create the app from the printed manifest and connect it. Send a direct message and get an answer. Turn the network off for a minute and write again. Mention the app in a shared channel and get one fixed line. Receive a notice. |
| Telegram | Make the bot with @BotFather and connect it. Write to it and get an answer. Stop the service, write, start it again and get the answer then. Receive a notice. |
| Discord | Make the bot, add it to a server and connect it. Write to it directly and get an answer. Turn the network off for a minute and write again. Receive a notice. |
| Pairing | Turn `identity.self_pairing` on, write `link`, call from a real phone, press star and the code, then 1. The next chat knows what was said on the phone. A carrier that does not attest the number must be refused. |
| Other agents | Give the card's address and a token to an agent built by somebody else, and have it leave a message. |
| Operator UI | Take over a chat conversation from a phone. |

## What the next epics can rely on

- The message kind of the channel contract is version 1 (`MESSAGE_CHANNEL_CONTRACT`). Its types are written out in `receptionist/test/contracts/frozen/message-channel.txt`, and a change of the contract is a change of that file in a pull request.
- A new text channel is a set of `MessageChannelParts`, one harness for the conformance suite and one entry in the list of adapters ([how](channels.md#the-message-contract)). Sessions, limits, the guard, notices and linking come from the runner.
- Ten rows of adversarial cases run on every channel, with a model that obeys the attacker ([the table](research/conversation-safety-test-catalogue.md#results-on-the-text-channels)). Running the whole catalogue against real models is still the later story `adversarial-suite` of epic 2.

## Deferred

- Email outreach and any email channel, until the study is done and decided on.
- Forwarding or handing a text thread to a person on the same platform; several other parties in one thread; answering in shared channels.
- Reading attachments, images or links.
- Cardea calling other agents; A2A streaming and push notifications; a root agent card; OAuth for agents.
- Operator commands written in a chat channel.
- SMS, WhatsApp, Teams and Google Chat.
- Moving history written before a link onto the linked contact.
- Persisting text sessions across restarts; renaming calls in tables and commands.
- Pantheon-mode identity (Rolodex) behind the same link interface.

## Open decisions

- **The email study (PANT-2412).** It simulates about a hundred people reading an email from the receptionist, with the model set in the wizard and at most 600 model calls. The operator has not said yet whether to run it. Whether there is an email channel at all is decided from its result.
- **The version.** A minor version is proposed for the release that carries this epic. No release and no tag was made here.
