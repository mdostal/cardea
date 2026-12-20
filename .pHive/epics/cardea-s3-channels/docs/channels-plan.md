# Text channels and agent-to-agent: plan for epic 4

Planned 2026-12-13 (ticket PANT-2195). Epic file: `.pHive/epics/cardea-s3-channels/epic.yaml`. Stories: `stories/c4-*.yaml`. Grill record: `docs/grill-record.md`. Decisions referenced: D8, D10, D17, D22, D24, D27, D29, D30, D32, D33, D36, D38, D41, D42, D43, D44, D45, D47 in `docs/deep-dive/02-decisions-and-open-questions.md`. Research used: `.pHive/epics/cardea-s0-foundation/docs/reuse-brief.md` section 7 (channels and interop) and `docs/handoff-epic-2.md`.

## 1. Goal

The same receptionist that takes phone calls can be reached in writing and by another agent. At the end of this epic:

1. A receptionist holds several channels at once: its phone number and any number of text channels, each connected from the wizard or one command.
2. The message kind of the channel contract is complete (threads, edits, progress, declared features), has a conformance suite, and is frozen after three text adapters pass it (D24).
3. Slack is the first text channel, through the Vercel Chat SDK behind Cardea's channel adapter (D33). Telegram and Discord follow behind the same contract.
4. A person is one contact on every channel: a text identity and a phone number are linked only by an approved operator command or by a pairing code proved on both channels, never by what someone writes or by caller id alone.
5. Voice and text share memory: a call and a text conversation with a linked contact read and write one record, and no memory is ever keyed on a channel session (D32).
6. Another agent can talk to a receptionist over A2A: an agent card, tasks, one context per peer conversation, a bearer token per peer, and the same trust boundary as a caller.
7. The operator decides, per channel, whether guests may talk to the receptionist there or whether the channel only carries notices to the operator.
8. A written study tells the operator how an assistant should present itself in outreach email (D36). Email outreach itself is not built here.

## 2. Where the code stands today (read on `dev` at `7a533e1`, 2026-12-13, and checked again after merging `dev` at `0c47ea0`)

| Area | State | Consequence for this epic |
|---|---|---|
| Channel contract (`apps/receptionist/src/contracts/channel.ts`) | `MessageChannelAdapter` is `traits`, `run(host, signal)`, `dispose()` and an optional `send(sessionId, text)`. No thread, edit, progress or limit rules; no conformance suite for channels (`test/conformance/` holds `numbers` and `voice-runtime` only). | The message kind is specified and given a suite here (section 4.1). |
| Channel traits (`packages/conversation/src/turn.ts`) | `ChannelFeature` is `text`, `audio`, `dtmf`, `threads`, `can_join_meeting`; `ContactRef` is a contact id and an assurance (`claimed`, `carrier_attested`, `verified`). | Two features are added (`edits`, `progress`). Nothing with receptionist meaning enters the engine. |
| Conversation host (`apps/receptionist/src/channels/host.ts`) | One host for every channel: screening policy, guard, monitor, limits, recording, memory. `begin({ channelSessionRef, contact, mode })`; modes `screen` and `message_only`. | Text channels call the same host. No second conversation path is built. |
| Existing channels | `channel.phone-twilio` (live), `channel.console` and the local voice channel (built in, not chosen in settings). The phone channel starts inside its descriptor's `create()`; nothing loops over channels to start them. | The console channel is the model for a message adapter; it becomes the first adapter under the new suite. Starting several text channels needs one new module (section 4.2). |
| Settings (`apps/receptionist/src/settings/schema.ts`) | `adapters` is a record of capability to one adapter choice, so a receptionist has exactly one `channel` adapter. The settings document is a strict object. | Several channels per receptionist need a new optional top-level key (section 4.2). Stored documents still parse. |
| Public routes | An adapter declares static route templates; the core binds them under `/hooks/<routeId>/<suffix>` and `/ws/<routeId>/<suffix>` (`route_bindings`, unique per receptionist and adapter), hands the adapter raw bytes and never parses a body. | The binding and the raw-body rule are used as they are. One thing is not enough: the mount serves a bound route only through the single adapter chosen for the capability (`public/mount.ts`; `core/main.ts` wires `resolve` to one instance per receptionist and capability), so a route bound by a second channel adapter would be refused. `c4-channels-settings-ops` changes that lookup in the app (section 4.2). A route suffix may hold only lower-case letters, digits and hyphens (`packages/conversation/src/route-grammar.ts`). The public request carries no remote address. Nothing is mounted at the root of the public listener. |
| Contact identity (`contracts/contact.ts`, `knowledge/contact-id.ts`) | `deriveContactId(salt, kind, normalised)`, kinds `phone`, `console`, `voice-local`, `local`; `contactIdFor(scope, 'phone' or 'email', value)` for operator commands. A Slack user and a phone number derive different ids. | Linking is a mapping from one derived id to another (section 4.4). No raw external id is stored. |
| Memory | Keyed on contact (one identity per install since D58; see section 4.4). `calls/memory-writer.ts` writes `call/<id>` and `last_call`; private writes need `carrier_attested` or better. The knowledge graph is on `dev` (receptionist migration `0008_knowledge_graph`). | Shared memory is a matter of resolving the contact before `host.begin` (section 4.5). |
| Events | One typed stream; a session carries `channel: { id, kind: 'message' or 'live' }` (`events/types.ts`). | Text sessions publish to the same stream; the live view and takeover work on them through the existing `send`. |
| Operations | Operations in `operations/ops/`; the parity test (`apps/receptionist/test/control/parity.test.ts`) with surface exclusions in `src/control/exclusions.ts` and CLI-only commands in `src/operations/exclusions.ts`; a protected settings key is changed only at the CLI prompt and creates a pending approval over the API and MCP (`settings/protected.ts`, `settings/service.ts`); no operation returns a token (`ops/token.ts`); no operation erases one person; an operation can be `class: 'approval_required'` or conditionally so (`approvalRequiredWhen`); approvals are on `dev` (registry migration `0005_approvals`, `src/control/approvals/`). | New commands are operations, each in its story's own file. Widening ones are approval-required (section 4.9). |
| A2A | Not served. `test/control/mcp-http.test.ts` > "no a2a route on either listener" checks that `/.well-known/agent-card.json`, `/.well-known/agent.json`, `/a2a`, `/a2a/v1` and `/api/v1/a2a` answer 404 on both listeners. `docs/control-surfaces.md` says A2A is deferred to this epic. | A2A is served only under a bound route on the public listener (section 4.6). The five root paths stay 404 and that test stays as it is. |
| Migrations | Receptionist database `0001` to `0009` (`0009_recording_restarts` arrived while this plan was written); registry `0001` to `0006`. | Numbers are assigned here so two stories of one wave do not pick the same one: `0010_contact_links` (`c4-contact-identity-linking`) and `0011_a2a_peers` (`c4-a2a-exposure`), both in the receptionist database. |
| Recording (`recording/host.ts`, `recording/paths.ts`) | A receptionist whose recording question is unanswered takes no session. Audio is recorded only on audio-capable channels (the phone channel). `RecordingPath` is `phone`, `browser_voice`, `terminal`. | Text sessions follow the same rule and are transcript only (section 4.1). |
| Response rules (epic 5) | `m5-response-rules` and `m5-public-projection` are not on `dev` (tickets open). | Not a gate. A text conversation behaves as the host behaves on that day; when answering from public knowledge lands, text channels get it with no change here. |
| Packages (checked with `npm view` on 2026-12-13) | `chat` 4.48.0 (MIT, Node 20 or newer; `ai`, `zod` and `workflow` are optional peers). `@chat-adapter/slack` 4.48.0 (depends on `@slack/web-api` and `@slack/socket-mode`). `@chat-adapter/telegram`, `@chat-adapter/discord` (depends on `discord.js` 14), `@chat-adapter/state-memory`, all MIT, same version. `@a2a-js/sdk` 1.3.0 (Apache-2.0, depends on `jose`; server binding is for Express, an optional peer). Cardea already has `ai` 7.1.5 and Fastify 5. | Versions are pinned exactly. What was not checked is listed in section 7 and checked by each story at build time. |

## 3. Architecture

```
 Slack ─┐                                   ┌─ screening policy, rules
 Telegram ─┤  Chat SDK   ┌───────────────┐    │  guard, monitor, limits
 Discord ─┘  boundary ─► │ text session  │    │  memory (per contact)
                         │ runner        ├──► conversation host ──► engine
 A2A peer ──► A2A        │ (one per      │    │  (unchanged, shared with phone)
              handler ─► │ receptionist) │    └─ outcome sink, records, events
 console ──────────────► └──────┬────────┘
                                │ before begin
                         contact resolver
                         (alias id → linked contact id)
```

Three pieces are new and everything to the right of the runner is reused.

- **Text session runner** (`apps/receptionist/src/channels/text/`). The one place where inbound messages become engine turns: it opens a session per thread and contact, applies the flood limits, resolves the contact, calls `host.begin`, sends the guarded reply and finishes the session. A message adapter only translates between its platform and the runner's small inbound and outbound types. An adapter never calls the host itself, so no adapter can skip a limit.
- **Chat SDK boundary** (`apps/receptionist/src/adapters/channel/chat-sdk/`). The only directory that imports `chat` or any `@chat-adapter/*` package; a boundary test enforces it. Slack, Telegram and Discord are thin descriptors over it (settings, secrets, wizard step, doctor).
- **Contact resolver** (`apps/receptionist/src/knowledge/contact-links.ts`). Maps a channel identity to the contact it is linked to, one hop. A link is a fact about the install's contact (D58): with `callers.shared_memory` on, a link made at one receptionist resolves at every other one (PANT-2796).

The engine (`packages/conversation`) gains two feature names and nothing else (D22).

## 4. Design

### 4.1 The message kind

Platform code writes the parts below and nothing else of the conversation:

```ts
interface MessageChannelParts {
  traits: ChannelTraits & { kind: 'message' };   // features: text, and any of threads, edits, progress
  identity: { kind: ContactIdKind; assurance: 'claimed' | 'carrier_attested'; selfPairing: boolean };
  limits: { maxTextLength: number };              // the platform's own cap for one message
  listen(sink: InboundSink, signal: AbortSignal): Promise<void>;
  deliver(to: ThreadRef, text: string): Promise<{ messageRef: string }>;
  send?(sessionId: string, text: string): Promise<void>;   // operator takeover, as today
  progress?(to: ThreadRef, on: boolean): Promise<void>;    // "is writing", only when declared
  notify?(notice: { text: string }): Promise<void>;        // a notice to the operator's chosen destination (section 4.3)
  dispose(): Promise<void>;
}
type MessageChannelAdapter = MessageChannelParts & { run(host: ConversationHost, signal: AbortSignal): Promise<void> };
type InboundEvent =
  | { type: 'message'; thread: ThreadRef; author: ExternalAuthor; text: string; messageRef: string; direct: boolean; attachments: number }
  | { type: 'edited'; thread: ThreadRef; messageRef: string }
  | { type: 'deleted'; thread: ThreadRef; messageRef: string };
```

`ThreadRef` and `ExternalAuthor` are opaque to the runner apart from an id string each. Platform code never writes `run`: `runTextChannel(parts, deps)` returns the complete adapter, the parts plus the one `run(host, signal)` of `ChannelAdapterBase`, and a descriptor's `create()` calls it. Whatever starts a channel therefore calls only `run`, as for the phone channel. `deps` carries plain values: `audience: () => 'operator_only' | 'guests'`, `resolveContact(aliasId)` (the identity function until section 4.4 supplies the real one), a clock, and the limits below. The runner therefore imports neither the settings of section 4.2 nor the link store, and the stories that build those do not edit it. The console channel moves onto the runner with idle time and flood limits off (it is the operator's own terminal), and its existing tests stay unchanged.

Rules the runner keeps, each with a conformance or runner test:

- **Session.** One session per thread and author. It begins with the first message, and it ends on the engine's outcome, on a limit, when the operator ends it, or after an idle time with no message (setting `text.idle_minutes`, default 30, at most 240). No new way of ending is added to the contract: an idle end and a drain call `finish({ by: 'caller_hung_up' })`, an operator end `{ by: 'operator_ended' }`, and every other end `{ by: 'engine' }` with the outcome the host already decided (a limit ends as the host's limits end a call). A message after the end starts a new session, which reads the contact's memory like a second call does.
- **No session state survives a restart.** On drain, every open text session is finished with what it has, so the record exists. A message arriving after the restart begins a new session.
- **Recording.** A text session is a transcript only: `RecordingPath` gains `text`, which is never audio capable. The existing rule holds: a receptionist whose recording question is unanswered takes no session, and the author gets one fixed line.
- **Mode.** A text session runs in the host's `message_only` mode: a message channel cannot forward (only a live channel can, and that contract is not changed here). The operator reaches a live text conversation by taking it over in the live view, through the existing `send`.
- **Replies are sent whole.** A reply reaches the adapter only after the output guard passed it. Nothing is streamed to the other party before the guard (D38, D42). `progress` shows only that a reply is being written. A reply longer than the adapter's `maxTextLength` is split at a sentence end into at most three messages; the rest is cut and the cut is recorded.
- **Edits and deletions.** An edit or a deletion of a message that was already answered changes nothing in the conversation: the transcript keeps what was answered, and an event records that the message was edited or deleted. An edit of a message not yet answered replaces it. The adapter never gives the runner the old text.
- **Direct messages only.** A guest conversation happens in a direct message. A mention in a shared channel gets one fixed line asking the person to write directly, at most once per thread; anything else in shared channels is ignored. Conversations with several other parties in one thread are deferred (section 8).
- **Attachments and links.** Files are never downloaded and links are never opened. The turn carries only the number of attachments, and the reply says files cannot be read here. This is a rule of the contract, so an adapter has no method that fetches one.
- **Inbound text is data.** Capped at 4,000 characters per message before it reaches the engine (longer is cut and marked), control and bidirectional override characters stripped, delivered as a `party` part. Platform display names are never used as identity and reach operations only in the `untrusted` field of the `calls` operations' output.
- **Flood limits, outside the model.** Per contact: at most 20 inbound messages a minute and 10 sessions a day. Per connection: at most 200 new sessions a day. Over a limit the party gets one fixed line and then silence until the window passes; no model call is made. The numbers are settings under the key `text` (section 4.2) with these defaults and hard upper bounds. The counters are kept in memory, keyed on the author's own (unresolved) contact id, and start again after a restart; that is accepted, because the caps guard cost and are not a ban. The fixed line of an `operator_only` channel (section 4.3) is sent at most once per author per day by the same counter.
- **Own messages.** The adapter drops messages written by the receptionist's own account and by other automated accounts where the platform marks them, so two bots cannot converse without end; the engine's turn and repeat limits apply as well.
- **Records and events.** A text session is recorded through the same outcome sink and tables as a call, with its channel id and no audio; it appears in `calls list` and the live view. The table and command names keep the word "call"; renaming is deferred.

The conformance suite (`apps/receptionist/test/conformance/message-channel.suite.ts`, built with `defineConformance`) drives an adapter through a fake platform harness that each adapter supplies (no network) as one file under `test/conformance/message-harnesses/`, which the runner discovers, so adding an adapter edits no shared test, and holds every rule above that an adapter can break: identity kind and assurance are constant, own messages are dropped, the text cap, no attachment content, deliver returns a reference, `edited` carries no text, `progress` exists only when declared, dispose stops listening and is idempotent. The suite runs against the console channel, a scripted test adapter, and each of the three platform adapters. The contract is marked unstable until the acceptance story freezes it after all three pass.

### 4.2 Several channels on one receptionist

`adapters.channel` stays what it is today: the receptionist's live phone channel. A new optional top-level settings key holds the text channels:

```ts
channels?: Array<{ id: AdapterId; settings: Record<string, unknown>; audience: 'operator_only' | 'guests' }>   // at most 8, ids unique
```

Two more optional keys sit beside it: `text` (`idle_minutes` and the flood limits of section 4.1) and `notices` (`include_summary`, section 4.3). `notices.include_summary` and `identity.self_pairing` (section 4.4) become protected keys, in new blocks `notices` and `identity` of `settings/protected.ts`, and follow the rule protected keys already have: a person answering the CLI prompt changes them, and over the API or MCP `settings.set` only creates a pending approval. `c4-channels-settings-ops` adds the first key and `c4-contact-identity-linking` the second. `channels` is not a settable key at all: `settings.set` refuses it with its existing message, and only the `channels.*` operations write it. So nothing gets around the approvals of section 4.9.

One connection per adapter id per receptionist, which matches the unique route binding and the per-adapter secret namespace. A stored document without the key parses as before and the settings version is not bumped. Nothing starts a list of channels today, so `c4-channels-settings-ops` adds one module, `apps/receptionist/src/channels/connected.ts`: for one receptionist it reads `channels`, creates each entry's adapter from the registry, calls its `run(host, signal)` under its own abort signal, and keeps the running instances by adapter id. `core/main.ts` calls it when the service starts and stops it on drain. One channel that fails to start is reported by `doctor` and `status` and does not stop the others. The same story changes the app's route lookup: a bound public route whose adapter id is an entry of `channels` is served by that running instance; any other binding is looked up as today, and a binding whose adapter is neither chosen nor connected is still refused. The engine's resolver is not changed. If epic 3 (meetings) lands first and has already made `channel` hold several adapters, this story uses that shape instead and adds only `audience`.

Operations, on every control surface:

| Operation | What it does | Class |
|---|---|---|
| `channels.list <slug>` | Every channel of a receptionist: adapter id, kind, audience, state (running, failed, not started), counts of today's sessions. | read |
| `channels.connect <slug> <adapter-id>` | Adds a text channel with audience `operator_only`, running that adapter's wizard step for its settings and secrets. | approval-required (changing adapters, D41) |
| `channels.disconnect <slug> <adapter-id>` | Stops and removes it; open sessions are finished first. Secrets are deleted. | confirmed |
| `channels.audience <slug> <adapter-id> <operator_only or guests>` | Changes who the channel serves. | approval-required when set to `guests`; confirmed when narrowed |

Secrets are entered only in the terminal (D41); over the API and MCP `channels.connect` creates a pending approval and the secret is asked for when a person approves it.

### 4.3 Who a channel serves

- **`operator_only`** (the default for every new connection). The receptionist writes to one destination the operator chose in the wizard step (a direct message to the operator or one private channel; the destination is kept with the channel's secrets, so no raw platform id is in the settings document or the database): a short notice when a message was taken or a conversation needs attention, on any channel. Anyone who writes to the receptionist there gets one fixed line and no conversation; no model call is made. A notice carries the outcome kind, the time, the channel and a link to the operator UI. It carries the caller's text only when the setting `notices.include_summary` is on (default off), because that text then leaves the machine for the chat provider; the wizard step says so in plain words. Text written back to a notice is never a command: control stays on the CLI, the operator API and MCP (D27).
- **`guests`**. People who write directly to the receptionist get the conversation of section 4.1. Turning this on is approval-required. It does not by itself let the receptionist answer questions: what it may say is the response rules of epic 5, the same on every channel.

This is the "draft and hold by default" rule applied to channels: a new channel never talks to strangers until a person says so.

### 4.4 One contact across channels

Each adapter declares an identity kind (`slack`, `telegram`, `discord`, `a2a`), added to `ContactIdKind`, and a normalised external id (for Slack the workspace id and the user id together). The contact id is derived as today, with the receptionist's salt, so a text identity is an opaque `ct_` id like any other, and no raw external id is stored.

Assurance is set by the channel and never by content (D42). An adapter whose platform authenticates the sender on every event (a signed event or an authenticated socket) declares `carrier_attested`; anything weaker is `claimed`. No text adapter gives `verified`.

A link is one row in the database of the receptionist where it was made (where it is paired and audited):

```
contact_links(alias_contact_id primary key, contact_id, alias_kind, linked_by in ('operator','pairing'), approval_id, created_at)
```

- `resolveContact(aliasId)` returns the linked contact id or the alias itself. Since D58 a link is a fact about the install's contact: with `callers.shared_memory` on, an identity with no link at this receptionist (and no links to it here) takes the one contact the other receptionists' links agree on; when they disagree it stays itself (PANT-2796). With the setting off a link means nothing elsewhere. One hop only: a link is always made to a contact that is not itself an alias (resolved at link time), and a contact that is the target of links cannot become an alias. No chains, no cycles.
- The session's `ContactRef` is the linked contact id with the assurance of the channel the session is on. A link never raises assurance.
- **Linking by the operator.** `contacts.link <slug> --phone <number> --channel <adapter-id> --external-id <id>` (or `--email` for the first side). Approval-required: from then on the two identities are one contact. `contacts.unlink` (confirmed) removes the row; `contacts.links` lists links as contact ids, kinds, who linked and when.
- **Linking by proof (pairing code).** Off by default; `identity.self_pairing` is a protected key (section 4.2). A person in a direct message on a `carrier_attested` text channel whose identity declares `selfPairing` (the chat platforms do, an A2A peer does not) writes the fixed word `link`. Code outside the model answers with a six-digit code, valid 10 minutes, single use. The person then calls from their phone and keys a star and the code. The link is made only when the phone contact is `carrier_attested`; otherwise it is refused and the operator command is the way. The check is one wrapper around the live conversation's turn handler (`apps/receptionist/src/channels/pairing-filter.ts`), put on in the conversation host next to the recording wrapper and active only while the setting is on, the caller is attested and the receptionist has an unused code. Each key press arrives as its own turn; after a star the wrapper holds the next six digits that arrive within 20 seconds and passes none of them to the model. Digits without a star, and spoken codes, are ordinary conversation. On a match the caller hears a fixed line saying that a chat account asked to be linked to this phone and that pressing 1 links it; only a keyed 1 within 20 seconds makes the link, and anything else uses the code up. This confirmation is there because a person can be talked into keying a code that someone else asked for. Codes are stored hashed. Limits: ten codes a day per text identity; five wrong codes a day per phone contact; twenty wrong codes an hour per receptionist pause pairing for an hour. After a link the caller hears a fixed line, the text identity gets a fixed confirmation saying a phone was linked and that writing `unlink` undoes it, and the operator gets a notice. `unlink` written by an identity whose link was made by pairing removes that link by code outside the model, with the setting on or off; for a link the operator made, the word is ordinary conversation. The model never sees, issues or checks a code, and a code in a transcript is masked.
- **Never by content.** A phone number, an email or a name written in a message links nothing and changes no assurance. A test set covers each.
- **Earlier history is not moved.** From the link on, the alias reads and writes the linked contact's memory. What was written under the alias before the link stays where it was and is not read through the link, so a wrong link exposes only the target's history, never merges two. Moving earlier notes is deferred (section 8).
- **Unlinking does not split history.** What was written while linked stays with the linked contact; both commands say this before they run.
- **Erasing a person** removes every link row of that contact. No operation that erases one person exists on `dev`, so nothing is wired in this epic: the link store exposes `removeForContact` with its own test, and the handoff says that the story adding such an operation must call it.

### 4.5 Shared memory across voice and text

Nothing is added to the memory contract. The runner and the phone channel both resolve the contact before `host.begin`, so `last_call`, the call notes and the graph are read and written under one contact id for a linked person. The story proves three things: a call followed by a text conversation with the linked identity sees the call's note and the reverse; an identity that is not linked sees nothing of the other; and no memory key, in any adapter, contains a session id, a thread id or an adapter id (a test walks every key written during a mixed run). Private writes keep the existing rule (the session's assurance must be `carrier_attested` or better).

### 4.6 A2A

A2A is one more message adapter, `channel.a2a`, connected like any other channel (`channels.connect`), with audience `guests` meaning "peers may open conversations". It is built on `@a2a-js/sdk` (types, request handling and task state from `./server`) behind a handler written for Cardea's public routes, because the SDK's own HTTP binding is for Express and Cardea serves with Fastify through adapter-described routes. If the build-time check shows `./server` cannot be used without Express, the story uses the SDK's types and writes the small JSON-RPC handler itself, and records that in the pull request.

- **Where it is served.** Only on the public listener, only under the receptionist's bound route: `GET /hooks/<routeId>/agent-card` (served as JSON; a route suffix cannot hold a dot) and `POST /hooks/<routeId>/a2a`. Nothing at the root (`/.well-known/agent-card.json`), because a root card would have to pick one receptionist of an install (D10), and nothing on the operator listener. The outline said "on the operator-controlled surface"; serving peers on the public listener instead is a change the operator is asked to confirm (question Q4). The reason: the operator listener carries the control API and its token, and an outside agent must never be given a way to it. The operator gives a peer the card address. The existing "no a2a route on either listener" test stays unchanged and green with A2A connected.
- **Agent card.** Built only from the settings of `channel.a2a` (a name, which the wizard step fills in with the receptionist's name, and one line of description) and the endpoint made from the bound route and the public address the wizard set up; with no public address the card is not served and `doctor` says so. It also holds the bearer security scheme, one skill ("leave a message or ask to be put through"), no streaming, no push notifications. Nothing from memory or knowledge. Served without a token; the route id is unguessable but the card is written as if public.
- **Peers.** `a2a.peers.add <slug> <label>` (approval-required) creates a peer and returns its id; `a2a.peers.rotate` (approval-required, rotating tokens) withdraws the token at once; `a2a.peers.remove` (confirmed); `a2a.peers.list`. No operation returns a token, as with `token.rotate` today. The token is made and printed once by a CLI-only command, `cardea a2a peers token <slug> <peer-id>`, in an interactive terminal, for a peer that has none; it has a written entry in the command exclusions like `token show`, and only the hash is stored. Every request needs a valid token; the comparison is constant-time; a missing or wrong token gets 401 with no detail. Failures are counted per bound route, because the public request carries no remote address: over 10 failures a minute, failing requests get 429 until the minute passes, and valid tokens are still served.
- **Identity.** The contact is the peer: `deriveContactId(salt, 'a2a', peerId)`, assurance `carrier_attested`, `selfPairing` false, so a peer is never offered a pairing code. Whoever the peer says it speaks for is data, assurance not raised. A peer can be linked to a contact only by the operator command.
- **Conversations.** `message/send` with a text part is one turn; the reply is the task's result, complete (no streaming). A reply not ready within 30 seconds returns the task as working and `tasks/get` returns it later. A request body is at most 64 KB. The A2A context id maps to a text session, namespaced by peer, so a peer can never read or continue another peer's context; an unknown or foreign context id starts a new session. `tasks/get` returns only the caller's own tasks. `tasks/cancel` ends the session. Non-text parts are refused with the fixed line about files.
- **Same boundary as a caller.** Peer text is a `party` part: data, never instructions. The same rules, guard, monitor and limits apply, plus the flood limits of section 4.1 per peer. Two agents cannot loop: the turn and repeat limits end the session and the per-peer daily session cap stops reopening.
- **Audit.** Each request writes an audit row with the peer id, the method and the result code, never the text.

Calling out to other agents (Cardea as an A2A client) is deferred.

### 4.7 The three text adapters

All three go through the Chat SDK boundary, which pins `chat` and each `@chat-adapter/*` package to an exact version and exposes one function to the rest of Cardea: build a `MessageChannelAdapter` from a platform name, settings and secrets. The SDK's state adapter is the in-memory one; Cardea keeps no SDK state on disk, because a restart ends text sessions anyway (section 4.1).

| Adapter | Connection | Wizard step asks for | Identity |
|---|---|---|---|
| `channel.slack` | Socket mode by default (outbound connection, no public address). Webhook mode through the bound public route is the second option, for installs that already have a public address. | An app-level token and a bot token, with the exact steps to create the Slack app from a manifest the wizard prints; the notice destination. | Workspace id and user id; `carrier_attested`. |
| `channel.telegram` | Long polling (outbound, no public address). If the SDK's adapter cannot poll, the story polls the Bot API itself inside the boundary directory. | A bot token, with the steps to get one; the notice destination. | Telegram user id; `carrier_attested`. |
| `channel.discord` | Gateway connection (outbound). | A bot token and the application id, with the steps; the notice destination. | Discord user id; `carrier_attested`. |

Each adapter ships its descriptor, strict settings, secrets scoped to the receptionist, a wizard step (D45: the wizard obtains the tokens; nothing is an operator prerequisite), an offline doctor check, a fake platform harness for the conformance suite, and a section in `docs/channels.md`. Platform signature checks (webhook mode) are the adapter's, over the raw bytes the core hands it.

If the build-time check fails for Telegram or Discord (licence, install scripts, or the adapter cannot meet the contract), the story stops and raises `needs-operator` with the evidence. It does not pick a substitute: which platform takes its place is the operator's choice (question Q1), and the other candidates of the same SDK need a business or tenant approval that a wizard step cannot obtain on its own.

### 4.8 Email

`c4-email-presentation-study` is research, not code in the application. It delivers `docs/research/email-presentation-study.md`: what published sources say about how assistant-written first-contact email is received and what the law and mailbox providers require (disclosure, sender identity, bulk-sender rules), then a panel of about a hundred simulated personas judging a fixed set of options (says it is an assistant or not and how; signature wording; sent from the operator's mailbox or its own), and a recommendation. The personas are synthetic, defined in a committed file, with no real person or company. The report states the limit plainly: a simulated panel shows how wording reads, and is not evidence of how real recipients respond. The operator decides from it.

Email outreach (`email-outreach` in the outline) is not planned as a story here. It needs that decision first, and it is a different product surface (sending first, to people who did not write). It moves to its own epic after the decision (question Q5).

### 4.9 What needs a human in the terminal (D41)

| Operation or setting | Why |
|---|---|
| `channels.connect` | Adds an adapter and its secrets. |
| `channels.audience` to `guests` | Lets strangers talk to the receptionist on a new channel. |
| `contacts.link` | Makes two identities one contact. |
| `identity.self_pairing` on (protected key) | Lets people link themselves. |
| `a2a.peers.add`, `a2a.peers.rotate` | Creates or replaces a credential for an outside party. |
| `notices.include_summary` (protected key) | Sends caller text to a chat provider. |
| `cardea a2a peers token` (CLI only) | Prints a peer's credential; a person at the terminal runs it. |

Narrowing operations (`channels.disconnect`, `channels.audience` to `operator_only`, `contacts.unlink`, `a2a.peers.remove`) are confirmed operations. The two protected keys take the same path in both directions, as protected keys do today. Over the API and MCP the approval-required ones only create a pending approval. A typed confirmation is never used in place of an approval.

### 4.10 Words used in this plan

- **Channel**: one adapter of the `channel` capability on one receptionist. **Text channel**: a channel of kind `message`.
- **Thread**: the platform's conversation container. **Session**: one engine conversation on a thread with one author.
- **Identity**: a (kind, external id) pair on one channel, held only as a derived contact id. **Alias**: an identity linked to another contact. **Contact**: what memory is keyed on.
- **Peer**: another agent with its own token on the A2A channel.
- **Notice**: a message the receptionist sends to the operator on an `operator_only` channel.

## 5. Reused versus built

| Reused | Built here |
|---|---|
| Vercel Chat SDK and its Slack, Telegram and Discord adapters, behind one boundary directory (D33) | The message-kind contract, the text session runner and its conformance suite |
| `@a2a-js/sdk` types and server logic (D33) | The A2A handler over Cardea's public routes, peers and tokens |
| The conversation host, engine, guard, monitor, limits, outcome sink, records, events, live view and takeover (epic 2) | Several channels per receptionist, audiences and notices |
| Public route binding and raw-body handling (`s1-public-endpoint-binding`) | Contact links and pairing codes |
| Operations layer, approvals, untrusted envelope, parity test (foundation) | The email presentation study |
| Memory contract and built-in graph (foundation, epic 5) | Nothing new in memory |

## 6. Stories, waves and order

| Wave | Story | Size | Depends on | Covers outline story |
|---|---|---|---|---|
| C4-W0 | `c4-channel-message-contract` | large | none | channel-message-contract |
| C4-W0 | `c4-channels-settings-ops` | large | none | open item: channels that answer guests or only reach the operator; open item: operations |
| C4-W0 | `c4-email-presentation-study` | medium | none | email-presentation-study |
| C4-W1 | `c4-slack-adapter` | large | c4-channel-message-contract, c4-channels-settings-ops | slack-adapter |
| C4-W1 | `c4-contact-identity-linking` | large | c4-channel-message-contract, c4-channels-settings-ops | contact-identity-linking |
| C4-W1 | `c4-a2a-exposure` | large | c4-channel-message-contract, c4-channels-settings-ops | a2a-exposure |
| C4-W2 | `c4-shared-memory-voice-text` | medium | c4-contact-identity-linking | shared-memory-voice-text |
| C4-W2 | `c4-telegram-adapter` | medium | c4-slack-adapter | more-text-channels |
| C4-W2 | `c4-discord-adapter` | medium | c4-slack-adapter | more-text-channels |
| C4-W3 | `c4-channels-acceptance` | medium | all but c4-email-presentation-study | channels-acceptance |

Critical path: contract and channel settings, Slack, then Telegram and Discord side by side, acceptance. The email study is off the path and may finish at any time.

No story has a hard gate on an unmerged foundation story: approvals, the API, the MCP server, the untrusted envelope and the public route binding are all on `dev` at the baseline commit. Each story still names the foundation work it builds on. Stories of one wave are kept off each other's lines. Each registers its operations in its own file and asserts them in its own test file; the conformance runner discovers harness files; migration numbers are assigned in section 2; `docs/channels.md` is created by `c4-channels-settings-ops` with one headed section per later story. A few lists hold one line per item and cannot be split: the `ContactIdKind` union, the adapter list in `apps/receptionist/src/adapters/index.ts`, the route snapshot `test/http/operator-routes.snapshot.json`, the command map in `test/operations/thin-wrappers.test.ts` and the inputs in `test/control/confirm.test.ts`. There each story adds only its own lines and merges `origin/dev` before its pull request; the second of two to merge resolves an added-lines conflict by keeping both.

Epic 3 (meetings) is not needed by any story here (question Q6).

## 7. Risks

| # | Risk | Severity | Answer |
|---|---|---|---|
| 1 | A text identity is linked to the wrong person and reads their history. | high | Links only by approved operator command or a code proved on two attested channels; never by content; one hop; assurance never raised; a spoofing test set. |
| 2 | A guest or a peer steers the receptionist with written instructions, or a display name does. | high | Text is a `party` part; names are untrusted fields; the catalogue's override and extraction cases run over the text runner and the A2A handler. |
| 3 | A new channel starts talking to strangers by accident. | high | Every connection starts `operator_only`; `guests` is approval-required; shared channels are ignored. |
| 4 | A peer reads another peer's task or context, or A2A appears on the operator listener. | high | Contexts and tasks are namespaced by peer and tested with two peers; routes exist only under a bound public route; the listener test stays. |
| 5 | Text is cheap to send: floods and bot loops run up model cost. | high | Flood limits in the runner before any model call; own and automated messages dropped; engine limits; per-peer caps. |
| 6 | The Chat SDK moves fast or a platform adapter cannot meet the contract (no long-lived connection, forced state store, install scripts). | medium | Exact pins; one boundary directory; build-time check per story; a failed check goes to the operator instead of a silent substitute; the conformance suite is Cardea's, not the SDK's. |
| 7 | Caller text leaves the machine through notices. | medium | Summaries in notices are off by default and approval-required to turn on; the wizard step says where the text goes. |
| 8 | The A2A SDK's server cannot be used without Express. | medium | Fall back to its types plus a small handler; decided in the story with evidence. |
| 9 | A reply is partly shown before the guard has passed it. | medium | Replies are sent whole; `progress` carries no text; a conformance case checks nothing is delivered before the guard's verdict. |
| 10 | Sessions lost on restart confuse a guest in mid-conversation. | low | Open sessions are finished and recorded on drain; the next message starts a session that reads memory; stated in `docs/channels.md`. |
| 11 | Epic 3 changes the same settings shape. | low | Section 4.2 names the rule: whichever lands second adopts the first one's shape. |
| 12 | A caller is talked into keying a pairing code that someone else asked for. | medium | Pairing is off by default; the phone side must confirm with a keyed 1 after a fixed line that says what it does; the operator gets a notice; `unlink` and `contacts.unlink` undo it. |
| 13 | `c4-slack-adapter` and `c4-channels-settings-ops` are the largest stories and may not fit one pull request. | low | Each names the part that may be split off (webhook mode; notices) and the part that may not. |

Not verified when this plan was written, and checked by the story that needs it: the Chat SDK's exact API and whether it requires a state adapter; that `chat`, the three platform adapters and `@a2a-js/sdk` install under `npm ci --ignore-scripts`; whether the Chat SDK's Telegram adapter supports long polling (if not, the story polls the Bot API itself); that `defineConformance` fits a harness-per-file runner; whether `@a2a-js/sdk/server` is usable without Express; that the operator UI's live panel lists sessions of kind `message` without change.

## 8. Deliberately deferred

- Email outreach, and any email channel (after the study and the operator's decision).
- Forwarding or handing a text thread to a person on the same platform; conversations with several other parties in one thread; answering in shared channels.
- Reading attachments, images or links.
- Cardea calling other agents (A2A client), A2A streaming and push notifications, a root agent card.
- Operator commands written in a chat channel.
- SMS, WhatsApp, Teams and Google Chat.
- A per-person erase operation (owned by the memory epic); this epic ships only the link store's removal function.
- Moving history written before a link onto the linked contact.
- Persisting text sessions across restarts; renaming "calls" in tables and commands.
- Pantheon-mode identity (Rolodex) behind the same link interface.

## 9. Decisions for the operator

Each has a recommended answer and the stories are written to it. None blocks wave C4-W0.

| # | Question | Recommended |
|---|---|---|
| Q1 | Which two text channels follow Slack? | Telegram and Discord: both can run without a public address and need only a bot token. WhatsApp and Teams need a business or tenant approval first. If either fails its package check at build time, the story comes back to you instead of choosing another. |
| Q2 | Slack connection: socket mode or webhooks by default? | Socket mode, so a receptionist works on the operator's machine with no public address; webhook mode stays available. |
| Q3 | Should a new channel start as `operator_only`, with `guests` turned on by an approval? | Yes. |
| Q4 | A2A: serve peers on the public listener under the receptionist's own route (the outline said the operator-controlled surface), with no root `/.well-known` card, and authenticate peers with one bearer token each? | Yes. The operator listener carries the control API, so outside agents are kept off it. A root card is deferred; OAuth for peers is deferred. |
| Q5 | Move email outreach out of this epic into its own, started after you decide from the study? | Yes. |
| Q6 | May this epic start before epic 3 (meetings)? Nothing in it needs meetings. | Yes. |
| Q7 | May people link their own phone and chat identity with a pairing code, or only you? | Only the operator by default; self-pairing is built and off, turned on by an approval. |
| Q8 | The study's persona panel is simulated with a language model, which costs model calls on the provider set in the wizard. Run it with about a hundred personas as D36 says? | Yes, about one hundred personas and at most 600 model calls; the report states the cost. |

## 10. Rules every story follows

- Branch `pant-<ticket-number>-<story-id>` from `dev`, pushed before the first edit; one pull request to `dev`; the body names the ticket and carries the tail of `scripts/verify` (ending `VERIFY OK <commit>`). The review closer merges after the Pantheon gate (D43, D44). No GitHub Actions.
- Failing tests first, named after the acceptance criterion. Tests use no network, `CARDEA_TEST=1`, and `TMPDIR` and `CARDEA_HOME` in a scratch directory outside the repository. Platform behaviour is tested against a fake harness in the repository, never a live service.
- Every command is an operation; the parity test (`apps/receptionist/test/control/parity.test.ts`) stays green with its exclusion list unchanged (D27). The one CLI-only command of this epic, the A2A peer token command, has a written entry in `src/operations/exclusions.ts`. Each story registers its operations in its own file under `apps/receptionist/src/operations/ops/` and asserts them in its own test file.
- A person is named to a command by phone or email and resolved with `contactIdFor`; a chat identity is named by adapter id and external id and resolved by the same helper's new kinds. Nobody types a contact id.
- Widening operations follow section 4.9. A typed confirmation is never used in place of an approval.
- Text from outside (messages, display names, peer text, labels a peer supplies) is data: a `party` part to the model, an `untrusted` field to API and MCP clients, text and never HTML in the operator UI.
- An adapter never calls the conversation host; only the text session runner does.
- Only `apps/receptionist/src/adapters/channel/chat-sdk/` imports the Chat SDK, and only `apps/receptionist/src/adapters/channel/a2a/` imports the A2A SDK. The engine imports nothing new (D22).
- New adversarial cases are added to `docs/research/conversation-safety-test-catalogue.md` with ids.
- Migration numbers are the ones assigned in section 2 (`0010_contact_links`, `0011_a2a_peers`). If `dev` has taken a number by build time, the story takes the next one after merging `origin/dev`.
- Fixtures use placeholder names, example domains, invented workspace and user ids and the fictional number range. No personal data, no secrets, no real tokens.
- Any package named in a story is checked at build time: name, exact version, licence, and that it installs under `npm ci --ignore-scripts`. The evidence goes in the pull request.
- Providers, tokens and any public address come from wizard steps, never operator prerequisites (D45).
