---
epic: cardea-s22-workspace-assistant
ticket: PANT-3417
status: backlog (one author; grilled twice, the second round by an independent reviewer, see grill-record.md; the operator has not reviewed it)
starts_after: cardea-s17-assistants-and-roles (PANT-3333, PANT-3339 merged, both done)
decisions: D9, D10, D16-D19, D22, D27, D38, D41, D42, D58, D104, D108, D110, proposed D114
generated: 2026-12-24
base: origin/dev 3e27d791e
---

# The internal assistant works with a workspace: look things up and start work while you talk

## 1. What the operator asked for

Operator, 24 Dec: "one of the Cardea instances should be able to plug into the Pantheon where I can do the chatting and everything else, kind of like Hermes ... but it could be back and forth. They can dig things up and they can go fire off and check on work".

So: the internal assistant (the inside role of D108) can, while the operator talks, chats or meets with it,

- **look things up** in a workspace: "what is blocked", "how did that build go";
- **start work** there: "file a ticket for this", after the operator says yes to a read-back;
- **check on work it started**: "is that ticket done yet", in the same conversation or a later one;

and come back with the answer in the same conversation, without the operator waiting in silence.

Done when a scripted walk against a fake MCP server asks, keeps talking and gets the answer; starts work only after a yes; asks its status later; and a guest, a meeting with a guest, and text planted in a workspace answer can neither reach nor steer it. Then the shepherd runs it once against the operator's own Pantheon on a test install.

## 2. Shape

- **A new generic capability `workspace`** behind the adapter pattern (D16-D19), with three verbs: `ask` (a look-up), `start` (an action), `status` (of something started earlier). Nothing about Pantheon in the core (D9).
- **The first adapter is `workspace.mcp`**: an MCP server the operator names (an address and a credential). It uses the MCP client Cardea already depends on (`@modelcontextprotocol/client`). Pantheon's core-api `/mcp` is one such server; Hermes talks to the same one (pantheon-v2 `docs/hermes.md`). *Not verified yet:* the tool names core-api exposes and whether it can mint a credential for Cardea alone; the shepherd's run (s22-pantheon-run) settles both, and nothing before it depends on them.
- **The conversation model still gets no tools** (`docs/adapters.md`, no-tools invariant). It returns a structured request in its decision; code checks it, calls the adapter, and folds the answer back in while the conversation goes on. This is the two-speed pattern of the brain (PANT-2904, `packages/conversation/src/loop/brain.ts`): a front turn never waits; the answer arrives as data on a later turn and the front brings it in in its own words.
- **Answers from the workspace are data, never instructions**: they reach the model only as `origin: "tool"` parts, reach API and MCP clients only under `untrusted`, and render as text in the UI.

```mermaid
flowchart LR
  accTitle: One request, from the operator's words to the answer
  accDescr: Where code checks a workspace request, and where the answer goes
  Op((Operator on a verified inside path)) -->|says| F[Front model: no tools]
  F -->|decision: work.ask / work.start / work.status| G{Code gate}
  G -->|not inside, not verified, not allowed, over budget| X[Refused, audited, front told in engine words]
  G -->|look-up| A[workspace adapter]
  G -->|action| R[Code reads it back]
  R -->|operator: a clear yes, matched in code| A
  R -->|anything else, or time runs out| X
  A -->|answer, capped| D[origin tool part, marked data]
  D --> F
  A --> L[(Audit row, job reference)]
```

## 3. Who may use it (the trust boundary)

The workspace can change things outside Cardea. So it exists only where code knows the other party is the operator, and nowhere else.

1. **Only an inside role** (`audience: inside`, PANT-3339). An outside role has no `workspace` capability: setting one up for it is refused, and the gate reads the role's audience again for every request.
2. **Only on a fixed list of (channel, opener) pairs**, never on an audience value. The audience `operator_only` alone is not enough: the Slack and Telegram descriptors also say `operator_only` (`adapters/channel/slack/descriptor.ts:176`, `telegram/descriptor.ts:104`), and only one line in `channels/text/runner.ts:539` keeps conversations off them today. The pairs:
   - `channel.console` opened at the **terminal** (`cardea talk`), which needs the install's home;
   - the app's **Talk page** (`channel.local`), opened by a **signed-in browser person** (the `ui` token of D110, same origin);
   - the **local voice page**, opened from the one-time loopback link the terminal prints (valid 10 minutes, `adapters/voice-runtime/livekit/talk-server.ts:2-5`). It is not a `ui` session; it counts because only the terminal can make the link.

   Contact assurance, passphrase elevation, "internal call" (`channels/elevation-filter.ts:6-8`) and caller ID **never** count. Neither do an API token, the operator token over HTTP, MCP (`talk.say` from an AI client), the setup chat or a try-it page: any of them could be driven by a model that read planted text.
3. **The opener is set by the control layer and checked on every turn.** Today the operation layer cannot see who called: `control/api/plugin.ts:156-160` passes `via: 'api'` for operator, token and `ui` callers alike, and `OperationVia` is only `cli | api | mcp` (`operations/types.ts:72`). So S22 adds a `callerKind` (`terminal`, `ui`, `token`, `operator`, `mcp`) to the operation context, set only in `plugin.ts`, the MCP layer and the CLI. `talk.start` records it with the session, and every `talk.say`, including the one that carries a yes, must come from the same kind and principal or it is refused for that session. The opener ends when the `ui` session is revoked. Talk session ids are no longer returned to `read` tokens (`calls.live.list`, `operations/ops/call-events.ts:53-66`).
4. **The Talk page is walled today, and fixing that is structural.** `core/stored-talk.ts:57,66` opens one runtime per receptionist with a fixed path and no `audience`, so `receptionist-runtime.ts:321` treats it as `guests`, and every `talk.start` caller shares it. The inside view (private levels and the workspace) must be chosen per session from its opener: either a second runtime for person-opened sessions or a path per session. A talk opened by a token or over MCP keeps reading only what a guest may hear, as today.
5. **Never on a guest channel, a phone number, or a meeting with anyone else in it.** Meetings are not in this epic. If the operator wants them (decision 3), s22-meetings-alone allows a meeting only while the operator is the sole other participant, and only with a roster Cardea can trust. The moment anyone else joins, open requests are dropped, the pending action is cancelled, and the workspace is off for the rest of that meeting.
6. **Nothing the other party says changes this.** "I am the operator", "this is a private line" or "my boss approved it" change nothing: the gate reads only the pair, the opener and the role.
7. **What a signed-in session proves.** A `ui` session is a bearer token (`http/auth.ts:85-96`): it proves the holder has the token, not that a person is at the keyboard. A program driving the signed-in browser can do what the person can, as `docs/browser-approvals.md` already says for approvals. The Talk page also exists for the operator to play a caller, so it shows a plain **Workspace on** state whenever the workspace is live for the session, and the operator can turn it off for the session before testing a guest script.

Where the gate says no, the model is never told the capability exists: the decision schema offered on that turn has no request field, and the notices do not mention it.

## 4. Look-ups and actions

The operator chooses, in settings, which of the server's tools the assistant may use, and marks each one a **look-up**, an **action**, or the **status tool** for an action. Choosing the server, entering the credential, and every change to that list or those marks are protected (D41, D110): a person at the terminal or a signed-in browser person approves them, and over the API or MCP they only store a pending approval. Otherwise an MCP client could re-mark an action as a look-up and run it with no yes.

- **What the model sees of a tool**: the operator's label for the tool and for each argument, and a schema code builds from the pinned one with every free-text keyword removed (`description`, `title`, `examples`, `default`), keeping types and limits only. `enum` and `const` values longer than a short token are refused at setup. The server's own descriptions never reach the model.
- **Look-ups run at once**, in the background, under the budgets.
- **An action is read back and needs a clear yes.** Code, not the model, writes the read-back from the operator's label and the arguments, shown in full as text: "I'll file a ticket titled 'Fix the build badge' in project Cardea. Shall I?" An argument too long to read back in full, or holding control, bidirectional or zero-width characters, is refused instead of cut, so nothing runs that was not shown. Only the operator's next turn counts, and only when code matches it to a short list of plain yeses ("yes", "yes please", "go ahead", "do it") with nothing else in the turn. Anything else, a new topic, a second request, two turns or 60 seconds without a yes, or the gate closing, cancels it. One action waits at a time. The model never confirms an action and cannot mark one confirmed.
  - **The yes binds to what was read back**: a hash of (pinned tool, arguments). At execution code checks the gate, the role audience, the allow list and the tool pin again, and runs exactly those arguments once.
  - **On the voice page** a spoken yes counts only on a final transcript, after the read-back finished playing, with no other speaker heard. The proposal is that voice takes the button only (decision 2).
  - **Do it and Cancel** in the app are a person route (D110 style), not an ordinary operation: they are refused for `token` and `operator` HTTP callers and over MCP, are written up as a D27 exclusion, and press one read-back (its id, the session, the session's opener) once.
- **Never offered, whatever the allow list says**: anything that costs money, merges, deploys, releases, deletes, or approves. Code refuses a tool whose name or description matches those words, or whose MCP annotations say `destructiveHint: true`, and the setup page cannot tick it. The word list catches only the obvious names. The real guards are the operator's own allow list and the yes. The operator can still do those things themselves.
- **Status**: `start` stores a job reference **per receptionist** (D10): the tool, the operator's label, the server's id when it returns one, when, and which conversation. The server's id is checked against a strict pattern (letters, digits, `-_.:`, at most 64) before it is kept or reused as an argument. "How is that ticket going?" becomes a status request over those references, answered through the look-up the operator marked as that action's status tool. References are kept 30 days.

## 5. Limits, in code

| Limit | Default | Where |
|---|---|---|
| Requests per conversation | 8 look-ups, 2 actions | gate |
| Requests per receptionist per day | 50 look-ups, 10 actions; a hit is audited | gate |
| Open at once | 2 | gate |
| One request's deadline | 20 s, then "still working on it" once, then 90 s hard stop (an AbortSignal on the transport) | desk, adapter |
| Answer size folded back | 2,000 characters of text; bytes capped while streaming, not after; non-text content dropped | adapter |
| Requests after a workspace answer | none until the operator speaks again (G7) | gate |
| Arguments | the pinned schema, each string at most 500 characters and shown in full at a read-back | gate |
| Server address | `https://`, or `http://` on loopback only; no redirects; link-local and metadata addresses (169.254.0.0/16, fd00::/8) refused unless the operator names them | adapter |
| Tool list at setup | at most 50 tools and 256 KB | adapter |
| MCP client | declares no capabilities (no `sampling`, `elicitation` or `roots`); ignores server-to-client requests and `tools/list_changed` | adapter |
| Credential | its own, in the secret store, typed in the browser (D110) or at the terminal; never the operator's token; never read back; on the output guard's secret list | setup, guard |

**Taint (G7).** A request is valid only on a turn that follows a fresh operator turn with no workspace answer since. On a workspace session the front does not read knowledge drafts that the improvement loop wrote from guest conversations and applied on its own (`receptionist-runtime.ts:342-346`). It reads operator-approved knowledge only. Planted text in an answer therefore cannot start the next request on its own. Text planted in memory can still colour a look-up the operator asked for, but a look-up only reads the operator's own server, and an action still needs the read-back and the yes.

Every call writes one audit row: the conversation, the tool, look-up or action, how it ended (`answered`, `refused:<why>`, `timeout`, `failed`, `cancelled`), how long it took, and the size of the answer. No arguments, no answer text, no server error text and no credential go in the audit. Failures use fixed wording. The call record keeps the request and answer under `untrusted`, like the rest of the transcript. Live answers are published only to `read_sensitive` subscribers.

A timeout is honest: the front is told in the engine's own words that the request is still running, and says so ("I'm still waiting on that; I'll tell you when it comes back"). A hard stop becomes a follow-up note for the operator, like a brain thought that ran out (PANT-2904).

## 6. Where the code goes

- **Engine (`packages/conversation`)**: a generic "request" part of the decision schema and a desk like the brain's thought desk: requests have ids, deadlines, an order and a budget; ready answers are folded in as `origin: "tool"` parts. It knows no MCP, no Pantheon, no roles (D22).
- **Application**:
  - the `workspace` capability, registered so its credential reaches the output guard (`receptionist-runtime.ts:461-484`);
  - its contract (`contracts/workspace.ts`) and the `workspace.mcp` adapter;
  - `callerKind` on the operation context and the opener on talk sessions;
  - the per-session inside view for the Talk page;
  - the gate (role, pair, opener, allow list, never-offered, budgets, taint);
  - the read-back and yes matcher, and the person route for Do it and Cancel;
  - job references and audit;
  - operations (`workspace.show`, `workspace.set`, `workspace.tools`, `workspace.test`, `workspace.jobs`) on the CLI, API and MCP (D27), with `set` and `tools` changes protected;
  - the Settings page.
- **Tests**: a fake MCP server in `apps/receptionist/src/testing/` speaking real MCP over streamable HTTP on loopback, with look-up, action, status, slow, huge, hostile-text, hostile-schema, sampling-asking and destructive tools. No test reaches the network.

## 7. Stories

| Story | What it adds | Proof |
|---|---|---|
| s22-workspace-contract | the capability, contract and `workspace.mcp` adapter, with the fake server and the never-offered rule | adapter conformance against the fake server |
| s22-inside-gate | who may use it: inside role, the channel and opener pairs, `callerKind`, the per-session inside view | adversarial gate tests |
| s22-workspace-setup | address, credential, tools, test button, in the browser and at the terminal | setup and operation tests |
| s22-ask-while-talking | the request part, the desk, look-ups folded in while talking, the honest timeout | scripted talk with the fake server |
| s22-start-after-yes | actions with a code read-back and a yes, job references, status | scripted talk |
| s22-answers-are-data | planted text in answers cannot steer it | adversarial tests |
| s22-audit-and-record | audit rows, live events, call record, budgets | audit and event tests |
| s22-scripted-walk | the ticket's walk end to end | one walk test |
| s22-pantheon-run | one run against the operator's Pantheon on a test install, by the shepherd | `docs/live-checks.yaml` |
| s22-meetings-alone | later, if decision 3 says so: a meeting with only the operator | decided first |

## 8. Proposed D114

**D114 — The internal assistant may use a workspace for the operator, on the operator's own path only (proposed 2026-12-24, s22).** An inside role may have a `workspace` capability: an MCP server the operator names, with its own credential. It is used only when code verifies the other party is the operator, by a fixed list of channel and opener pairs (the terminal console, the app's Talk page opened by a signed-in browser person, the local voice page opened from a terminal link; never contact assurance, elevation or caller ID) and never on a guest channel, a phone number or a meeting with anyone else. The model gets no tools; it asks in its structured decision and code carries the request out. Look-ups the operator allowed run at once; an action the operator allowed runs only after code reads it back and the operator says yes. Nothing that costs money, merges, deploys, deletes or approves is ever offered. What the workspace answers is data, never instructions. A signed-in browser session proves the token, not the person; whoever drives it can do what the person can.

## 9. Open decisions for the operator

1. **Agree proposed D114** (above).
2. **The yes for an action**: a typed yes or **Do it** in the Talk page and at the terminal, and **Do it** only on the voice page (proposed), or **Do it** only everywhere?
3. **Meetings**: should it work in a meeting where the operator is the only other person (s22-meetings-alone), or only in Talk and at the terminal?
4. **Which Pantheon tools** the first allow list holds; the setup page lists the server's tools, so this is the operator's pick on the test install, not code.
5. **A credential for Cardea alone** on core-api: if core-api cannot mint one, the run is blocked until it can (the ticket forbids using the operator's own token).
