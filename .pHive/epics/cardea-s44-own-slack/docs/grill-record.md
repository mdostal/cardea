# Grill record: cardea-s44-own-slack

**Source draft:** `docs/design-discussion.md`, `epic.yaml`, `stories/*.yaml` (Drafts for the operator's own Slack)

round_number: 1
unresolved_count: 14

Read against the code and the decisions on this branch. No tests were run. Facts about Slack's own service are from general knowledge and are marked **unverified**.

Most serious first. Code paths are under `apps/receptionist/src/` unless they say otherwise.

## G1. "Read the last ten messages" and "nothing older than the connection" exclude each other

- Kind: unresolved tension
- Draft: `s44-draft` criterion 1; `s44-read` description; "from the moment of the connection on".
- Evidence: On the first day, and in every quiet conversation for much longer, the last ten messages are older than the connection. Then either older messages are read, which the plan promises colleagues will not happen, or a draft is written without the conversation, which the draft story forbids. The thirty-day limit makes the same gap later. In a ticked channel only mentions arrive in Conversations (`s44-read` criterion 1), so the other nine messages are not among what is read either.
- Question for the planner: What is drafted when fewer than ten messages may be read, and may older ones be read for a draft without being stored?

## G2. One contact's memory is shared by every assistant of the install

- Kind: hidden assumption
- Draft: `s44-walls` criteria 2 and 4; D175; "never reaches a phone caller".
- Evidence: D58 gives a caller's memory to the install, and `callers.shared_memory` is on unless switched off (`calls/host.ts`, `calls/recall.ts`). The text channels run on the same host as calls, with memory. A contact may link a Slack account to a phone identity (`knowledge/contact-links.ts`), and from then on their sessions share one memory. A client who writes in Slack and then phones is the case the plan names as a risk. The walls story asks for the result and does not mention this setting, the links or the contact card, so it stands against a locked decision with no change proposed.
- Question for the planner: Is Slack text kept out of install memory altogether, and does D175 amend D58?

## G3. Asked for: an assistant per workspace or channel. Planned: one per workspace only

- Kind: unresolved tension
- Draft: `s44-walls` criterion 1; D175; the request ("separate assistants per workspace or channel").
- Evidence: A second assistant in the same workspace is refused. An operator with one workspace who wants one assistant for the client channels and another for buying cannot have it, and the plan names exactly such assistants. The narrowing is neither listed among the questions nor said to the operator. Existing installs may already have the Slack bot of one or more assistants in that workspace; the story does not say whether a bot counts as "connected" and so blocks, or is blocked by, the new connection.
- Question for the planner: Did the operator agree to leave out the split by channel, and what happens in a workspace where another assistant's bot already sits?

## G4. Reading the operator's direct messages also reads Cardea's own private notes

- Kind: hidden assumption
- Draft: `s44-read` criterion 1 ("a direct message ... arrives in Conversations"); "What is there".
- Evidence: D124 sends the internal assistant's private notes to one Slack direct message with the operator and "nowhere else"; operator notices can go to Slack as well (`NOTICE_DESTINATION`). With the operator's own token that conversation is a direct message like any other. The notes would come back in as messages from outside, be stored, belong to another assistant, and could get a draft. The same goes for every other bot and for Slack's own notices. No criterion leaves out bots.
- Question for the planner: Which direct messages are not people, and how is Cardea's own conversation with the operator kept out?

## G5. "A token with a right to write is refused" may refuse the plan's own connection

- Kind: hidden assumption
- Draft: `s44-connect` criterion 1; part 1 of the discussion; D174.
- Evidence: Events are to be used. Today they arrive over a socket opened with an app token whose right is named `connections:write` (`adapters/channel/slack/wizard.ts`), or at a public address. The plan does not say which. That right cannot post a message, but it is a right to write by name. If the app is also the bot's app, the same install holds a second token with `chat:write`, so "Slack itself refuses a message from Cardea" is true of one token and not of Cardea. **Unverified:** Slack lists a token's rights in its answers, so checking online is possible; today's checks look at the shape of a token only (`settings.ts`).
- Question for the planner: Which tokens does the connection hold, which rights are on the refused list, and must it be an app of its own?

## G6. Drafting is tied to switches that open much more

- Kind: unresolved tension
- Draft: `s44-draft`; "Held replies, the watching and drafting modes ... exist for mail".
- Evidence: In the code a connection drafts only when it serves guests and the assistant is set to respond with `may_respond` on; otherwise it only observes (`channels/autonomy.ts`, `effectiveAutonomy`). Turning on responding is a protected change for the whole assistant, its phone included. The same modes also hold `approve_before_send` and `auto_screen`, and held replies have an approval that sends. "No button, setting or API call sends it" therefore needs either a different path or proof that these cannot be set here. The story does not say which. LinkedIn's paste shows one way: its delivery refuses.
- Question for the planner: Does an own-Slack draft use held replies and their modes, and must an assistant be allowed to respond before it may draft?

## G7. "Until a person switches it on" does not say how, or who

- Kind: convention violation
- Draft: `s44-connect` criterion 2; `epic.yaml` proposed decisions.
- Evidence: D41 makes adding or changing an adapter and entering a secret take effect only after a person approves, and D110 allows that at a signed-in browser. The story does not call the switch, the ticked channels or a change of assistant protected, nor say what the API and MCP may do. Ticking a channel opens other people's words to an assistant and to a model provider. D27 also wants each of these as an operation on every surface or a written exclusion; none is named.
- Question for the planner: Which of connect, switch on, tick a channel and move to another assistant wait for an approval?

## G8. An unticked channel is only unread by Cardea's own choice

- Kind: unresolved tension
- Draft: `s44-read` criterion 2 ("nothing of it is read or stored"); the risk "Only ticked channels".
- Evidence: **Unverified:** Slack grants the right to read channels for all channels the person is in, not one by one, and delivers events for all of them. Then the messages of unticked channels do reach the process and are thrown away there. "Nothing is read" is not what a workspace owner or a colleague would find on the rights page, and `s44-connect` has the wizard show those rights. Private channels, group direct messages and threads are not named in any criterion; a thread reply without a mention in a ticked channel could be either.
- Question for the planner: Is the promise "not read" or "not kept", and which side are group messages, private channels and threads on?

## G9. The walls come after the messages

- Kind: unresolved tension
- Draft: `epic.yaml` dependencies: `s44-walls` depends on `s44-connect` only; `s44-read` and `s44-draft` do not depend on `s44-walls`.
- Evidence: Reading and drafting can ship and run while no wall exists. The other way round, the walls story tests that the other assistant finds nothing "in search, memory, notes or drafts", which cannot be tested before those stories are in. As written, `s44-walls` is either built first and passes on nothing, or last and leaves a time in which one assistant's Slack text is open to others.
- Question for the planner: What keeps the messages of the first connected workspace apart until `s44-walls` is merged?

## G10. "The lowest level of everybody in the conversation" is in the risks and in no story

- Kind: hidden assumption
- Draft: The last risk; `s44-draft` criterion 5 ("Given a client").
- Evidence: Knowledge levels are given to an assistant, not to the people it writes to. No story says how Cardea knows that a Slack user is a client, a colleague or a guest, or what an unknown person counts as. The criterion covers clients only and is testable only when somebody marked them. In a channel the readers are all its members, not those who wrote. The internal assistant holds internal knowledge by design, so its draft to a client is where a leak would happen. The operator copies it by hand, which is the only check named.
- Question for the planner: Where does a person's level in Slack come from, what is the default for an unknown one, and are silent channel members counted?

## G11. Where the messages show up is not limited to the assistant they belong to

- Kind: unresolved tension
- Draft: `done_when` ("a second assistant sees none of it"); `s44-read` criterion 1; `s44-walls` criterion 2.
- Evidence: `conversations.list` and `conversations.find` go across every receptionist the asker may reach, on the CLI, the API and MCP, with text for anyone holding `read_sensitive` (`operations/ops/conversations.ts`). An MCP client with that right, for example an agent working for another assistant, would read colleagues' Slack messages. The plan speaks of assistants and does not separate the operator's page, which should show them, from such a client. No criterion of this epic says that message text comes back in the `untrusted` field.
- Question for the planner: Who besides the operator's own browser may list or search these messages?

## G12. Other people's words: no story owns how long, how they are forgotten, or who else receives them

- Kind: convention violation
- Draft: Question 2 (thirty days, drafts seven); the risk "Other people's words".
- Evidence: No criterion mentions thirty days, seven days or forgetting a person. Transcript retention is off until the operator sets it (`settings/schema.ts`, `retentionOf` gives null), so the default would be "forever", not thirty days. `s44-read` follows a deleted message, but not what was made from it: a waiting draft, a summary, a memory line. The messages go to the chosen model provider. For mail D64 has the wizard say so; `s44-connect` does not.
- Question for the planner: Which story carries the periods and forgetting, and does the wizard name the provider that receives colleagues' messages?

## G13. Which messages get a draft is said in three ways

- Kind: unresolved tension
- Draft: `done_when` ("new messages to the operator get a draft within a minute"); `s44-draft` criterion 1 ("a message that needs an answer"); `s44-read` criterion 1 (direct message or mention).
- Evidence: Nobody is named as the judge of "needs an answer", and a test workspace with two made-up people cannot show how often it is wrong. Chat comes in bursts: three lines in a minute are three messages. Held replies allow one per conversation (`replies/store.ts`), so the draft is either rewritten while the operator copies it or stays behind. The minute is not in any story. **Unverified:** Slack limits history reads for some kinds of apps to about one request a minute with few messages, which would break both the minute and the ten messages; an app made inside one's own workspace may be exempt. The plan calls the limit strict and does not say which kind of app this is.
- Question for the planner: Who decides that an answer is needed, when is a burst over, and which kind of app and limit does the minute assume?

## G14. "Another company is its own install" cannot be seen from inside one

- Kind: hidden assumption
- Draft: `s44-walls` criterion 3; part 4; "an internal and personal one between the operator and clients".
- Evidence: The criterion states a rule and gives nothing to check: an install does not know which company a workspace belongs to, and the operator can connect a second company's workspace to a second assistant of the same install. A client's own workspace, which the risks mention, is by definition another company. **Unverified:** Slack can share one channel between two companies' workspaces, so one ticked channel may carry a second company's people and words. Two installs may also both connect the same workspace, and each knows nothing of the other.
- Question for the planner: What does the page do when a second company's workspace or a shared channel is connected, and is a client's workspace allowed at all?

## Claims that hold

- The Slack adapter knows a bot only: its manifest has bot rights, and only `xoxb-` tokens pass (`adapters/channel/slack/`).
- Held replies and the watching and drafting modes exist; the default life of a held reply is seven days, as proposed for drafts.
- LinkedIn has paste in and draft out, with a delivery that refuses (`adapters/channel/linkedin-paste.ts`).
- One assistant can have several connections of one adapter (`channels/connection.ts`).
- Nothing stops two assistants from taking the same workspace: no workspace id is stored in the settings.
- The wall between companies is the install, and levels decide inside it (D58).
- D174 and D175 are free numbers on this branch. Reading and drafting only fits D88's draft-only mode.
