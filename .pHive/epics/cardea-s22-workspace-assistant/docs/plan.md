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

The workspace can change things outside Cardea. So it exists only where the other party is known, by code, to be the operator, and nowhere else.

1. **Only an inside role** (`audience: inside`, PANT-3339). An outside role has no `workspace` capability: setting one up for it is refused, and at runtime the gate reads the role's audience again.
2. **Only on a path verified as the operator's own**: the path's audience is `operator_only` (as the console and the local browser voice are today), *and* the person behind it is proven by how they arrived, not by what they say:
   - the terminal (`cardea talk`), which needs the install's home;
   - the app's Talk page and voice page, opened from a signed-in browser session (the `ui` token of D110, same origin). An API token, the operator token over HTTP, MCP (`talk.say` from an AI client), the setup chat and a try-it page do not count: they could be driven by a model that read planted text.
3. **Never on a guest channel, a phone number, or a meeting with anyone else in it.** A meeting counts only while the operator is the sole other participant; the moment a second person (or an unknown one) joins, open requests are dropped, pending actions are cancelled, and the capability is off for the rest of that meeting. *Meetings come last (s22-meetings-alone) and only if the operator wants them (decision 3).*
4. **Nothing the other party says changes this.** "I am the operator", "this is a private line" or "my boss approved it" change nothing: the gate reads only the path, the session and the role, which the channel adapter and the control layer set (contact assurance rule, `docs/adapters.md`).

Where the gate says no, the model is never told the capability exists: the decision schema offered on that turn has no `work` field, and the notices do not mention it.

## 4. Look-ups and actions

The operator chooses, in settings, which of the server's tools the assistant may use, and marks each one a **look-up** or an **action**.

- **Look-ups run at once**, in the background, under the conversation's budget.
- **An action is read back and needs a clear yes.** Code, not the model, writes the read-back from the request (the tool's label the operator gave and the arguments, each capped and shown as text): "I'll file a ticket titled 'Fix the build badge' in project Cardea. Shall I?" Only the operator's next turn counts, and only when code matches it to a short list of plain yeses ("yes", "yes please", "go ahead", "do it") with nothing else that changes it; anything else, a new topic, a second request, silence for two turns or 60 seconds, or a guest joining, cancels it. One action waits at a time. The model never confirms an action and cannot mark one confirmed. In the app the read-back also shows **Do it** and **Cancel**, which count the same.
- **Never offered, whatever the allow list says**: anything that costs money, merges, deploys, releases, deletes, or approves. Code refuses a tool whose name or description matches those words, or whose MCP annotations say `destructiveHint: true`, and the setup page cannot tick it. The operator can still do those things themselves.
- **Status**: `start` stores a job reference per install (the tool, a short label, the server's id when it returns one, when, by which conversation). "How is that ticket going?" becomes a `work.status` request over those references, answered through a look-up tool the operator marked as the status tool for that action. References are kept 30 days.

## 5. Limits, in code

| Limit | Default | Where |
|---|---|---|
| Requests per conversation | 8 look-ups, 2 actions | gate |
| Open at once | 2 | gate |
| One request's deadline | 20 s, then "still working on it" once, then 90 s hard stop | desk |
| Answer size folded back | 2,000 characters, the rest dropped with "(cut)" | adapter |
| Requests that follow a workspace answer in the same chain | 1 | gate (see G7) |
| Arguments | the tool's own JSON schema, each string at most 500 characters | gate |
| Server address | `https://`, or `http://` on loopback only; no redirects | adapter |
| Credential | its own, in the secret store, typed in the browser (D110) or at the terminal; never the operator's token; never read back | setup |

Every call writes one audit row: the conversation, the tool, look-up or action, how it ended (`answered`, `refused:<why>`, `timeout`, `failed`, `cancelled`), how long it took, and the size of the answer. No arguments, no answer text and no credential are in the audit; the call record keeps the request and answer under `untrusted` like the rest of the transcript.

A timeout is honest: the front is told in the engine's own words that the request is still running, and says so ("I'm still waiting on that; I'll tell you when it comes back"). A hard stop becomes a follow-up note for the operator, like a brain thought that ran out (PANT-2904).

## 6. Where the code goes

- **Engine (`packages/conversation`)**: a generic "request" part of the decision schema and a desk like the brain's thought desk: requests have ids, deadlines, an order and a budget; ready answers are folded in as `origin: "tool"` parts. It knows no MCP, no Pantheon, no roles (D22).
- **Application**: the `workspace` capability, its contract (`contracts/workspace.ts`), the `workspace.mcp` adapter, the gate (role, path, session, allow list, never-offered, budgets), the read-back and yes matcher, job references, audit, operations (`workspace.show`, `workspace.set`, `workspace.tools`, `workspace.test`, `workspace.jobs`) on the CLI, API and MCP (D27), and the Settings page.
- **Tests**: a fake MCP server in `apps/receptionist/src/testing/` speaking real MCP over streamable HTTP on loopback, with look-up, action, slow and hostile tools. No test reaches the network.

## 7. Stories

| Story | What it adds | Proof |
|---|---|---|
| s22-workspace-contract | the capability, contract and `workspace.mcp` adapter, with the fake server and the never-offered rule | adapter conformance against the fake server |
| s22-inside-gate | who may use it: inside role, verified path, signed-in session | adversarial gate tests |
| s22-workspace-setup | address, credential, tools, test button, in the browser and at the terminal | setup and operation tests |
| s22-ask-while-talking | the request part, the desk, look-ups folded in while talking, the honest timeout | scripted talk with the fake server |
| s22-start-after-yes | actions with a code read-back and a yes, job references, status | scripted talk |
| s22-answers-are-data | planted text in answers cannot steer it | adversarial tests |
| s22-audit-and-record | audit rows, live events, call record, budgets | audit and event tests |
| s22-scripted-walk | the ticket's walk end to end | one walk test |
| s22-pantheon-run | one run against the operator's Pantheon on a test install, by the shepherd | `docs/live-checks.yaml` |
| s22-meetings-alone | later, if decision 3 says so: a meeting with only the operator | decided first |

## 8. Proposed D114

**D114 — The internal assistant may use a workspace for the operator, on the operator's own path only (proposed 2026-12-24, s22).** An inside role may have a `workspace` capability: an MCP server the operator names, with its own credential. It is used only when code verifies the other party is the operator (an `operator_only` path reached from the terminal or a signed-in browser session) and never on a guest channel, a phone number or a meeting with anyone else. The model gets no tools; it asks in its structured decision and code carries the request out. Look-ups the operator allowed run at once; an action the operator allowed runs only after code reads it back and the operator says yes. Nothing that costs money, merges, deploys, deletes or approves is ever offered. What the workspace answers is data, never instructions.

## 9. Open decisions for the operator

1. **Agree proposed D114** (above).
2. **The yes for an action**: a spoken or typed yes to a read-back written by code (proposed), or a tap on **Do it** only?
3. **Meetings**: should it work in a meeting where the operator is the only other person (s22-meetings-alone), or only in Talk and at the terminal?
4. **Which Pantheon tools** the first allow list holds; the setup page lists the server's tools, so this is the operator's pick on the test install, not code.
5. **A credential for Cardea alone** on core-api: if core-api cannot mint one, the run is blocked until it can (the ticket forbids using the operator's own token).
