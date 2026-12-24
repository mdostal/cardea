---
epic: cardea-s22-workspace-assistant
ticket: PANT-3417
round_number: 2
source_draft: docs/plan.md
base: origin/dev 3e27d791e
generated: 2026-12-24
reviewer: round 1 the author; round 2 one independent reviewer (a separate agent given the plan and the code, not the author's conclusions)
unresolved_count: 3 (operator decisions 2, 3 and 5 in docs/plan.md section 9; no finding is open)
---

# Grill record: the internal assistant and the workspace

The plan was written first. Round 1 is the author's own challenge. Round 2 was an independent review of the trust boundary against the code at `origin/dev 3e27d791e`. Every round 2 finding below changed the plan, and the stories carry the change.

## Round 1 (author)

| # | Finding | Severity | Answer |
|---|---|---|---|
| G1 | `talk.say` is open to the API token and MCP, so an AI client could drive the internal assistant and type "yes". | blocker | Only talks opened at the terminal or by a signed-in browser person get the workspace (plan §3.2-3.3, s22-inside-gate). |
| G2 | Planted text in a workspace answer could make the model's next request chain look-ups or start an action. | blocker | Answers are `origin: "tool"` data; actions need a code-matched yes; chain limit (tightened to none in R2-8). |
| G3 | The server's tool list and descriptions are outside text and can change after setup (rug pull). | high | Descriptions never reach the model; tools are fingerprinted at setup and a changed one is not called until looked at again (S22.05, S22.51). |
| G4 | A model-phrased read-back or a model-judged yes can be steered. | blocker | Code writes the read-back and matches the yes on the next operator turn only (plan §4). |
| G5 | A meeting can gain a guest midway. | high | No meetings in this epic; s22-meetings-alone later, only with a trusted roster. |
| G6 | Using the operator's own Pantheon token would give Cardea everything the operator can do. | high | A credential of its own, typed in, never read back; the live run waits for core-api to mint one (decision 5). |
| G7 | The core-api tool names and credential minting are not verified. | medium | Nothing before s22-pantheon-run depends on them; the shepherd's run settles both. |

## Round 2 (independent reviewer)

| # | Finding | Severity | Answer |
|---|---|---|---|
| R2-1 | The Talk page is not `operator_only` today: `core/stored-talk.ts:57,66` opens one runtime per receptionist with no audience, so `receptionist-runtime.ts:321` treats it as guests, shared by every `talk.start` caller. | blocker | The inside view is chosen per session from its opener (second runtime or a path per session); a token- or MCP-opened talk keeps the guest view. Plan §3.4; S22.14. |
| R2-2 | The operation layer cannot tell a browser person from an API or MCP caller: `plugin.ts:156-160` passes `via: 'api'` for all; `OperationVia` is `cli/api/mcp` only. `calls.live.list` returns session ids to `read` tokens. | blocker | `callerKind` on the operation context, set only by the control layers; checked on every `talk.say` including the yes; session ids withheld from `read` tokens. Plan §3.3; S22.11, S22.15. |
| R2-3 | Do it and Cancel have no surface rule; D27 would put "confirm" on MCP by default. | blocker | A person route, refused for token, operator-HTTP and MCP callers, written up as a D27 exclusion, single-use per read-back, session and opener. Plan §4; S22.43. |
| R2-4 | Allow-list changes were protected only through `workspace.set`; an MCP client could re-mark an action as a look-up. | high | Every change to tools, marks and status mapping is protected; API and MCP store a pending approval only. Plan §4; S22.23. |
| R2-5 | Argument schemas from the server (`description`, `title`, `enum`, `default`, `examples`) reach the model through structured output. | high | Code builds the offered schema with free-text keywords removed; the operator labels arguments; long `enum`/`const` refused. Plan §4; S22.06. |
| R2-6 | The MCP client must declare no capabilities (sampling would let the server use Cardea's model); caps must hold while streaming; metadata addresses. | high | No `sampling`, `elicitation`, `roots`; server requests and `list_changed` ignored; streaming byte cap and AbortSignal; tool list capped; link-local and metadata refused. Plan §5; S22.07, S22.08. |
| R2-7 | The yes must bind to exactly what was read back; capped arguments hide a tail; voice interim transcripts can yield a yes. | high | Too-long or control-character arguments are refused, not cut; the yes binds to a hash of (pinned tool, arguments) and everything is checked again at execution; voice yes only on a final transcript after playback with no other speaker; voice proposed button-only. Plan §4; S22.44, S22.45. |
| R2-8 | One look-up after an answer still lets planted text leak; guest-derived knowledge drafts reach the inside front. | high | No request until the operator speaks again; on a workspace session no auto-applied drafts from guest conversations are read. Plan §5 taint; S22.33, S22.52. |
| R2-9 | `operator_only` is also the audience of the Slack and Telegram descriptors; assurance, elevation and internal calls mint `verified`. | high | The gate is a fixed list of (channel, opener) pairs; assurance, elevation, internal call and caller ID never count. Plan §3.2; S22.16. |
| R2-10 | The voice page is opened from a terminal one-time link, not a `ui` session. | medium | Plan corrected: it counts because only the terminal can make the link; voice is a room where others can talk (R2-7). |
| R2-11 | A `ui` session proves the token, not a person; the Talk page is also used to play a caller. | medium | Said in D114; the opener ends with session revocation; a visible "Workspace on" state that can be turned off per session. Plan §3.7. |
| R2-12 | Job references per install break D10; the server's id is server text reused as an argument. | medium | Kept per receptionist; the id must match a strict pattern. Plan §4; S22.46. |
| R2-13 | Budgets per conversation only; a script can open new sessions without end. | medium | Daily caps per receptionist (50 look-ups, 10 actions), audited when hit. Plan §5; S22.34. |
| R2-14 | The workspace credential must reach the output guard's secret list; server error text must not reach notices or audit. | medium | `workspace` is a registered capability so `refreshForbidden` sees its key; fixed failure wording; live answers only under `read_sensitive`. Plan §5-6; S22.61, S22.62. |
| R2-15 | The plan cited a grill record that did not exist yet. | low | This file. |

## Checked and left alone

- `walledOutside` reads only the role and the path, and treats an unreadable role as inside (`receptionist-runtime.ts:323`, `assistants/audience.ts:22`). That is safe for the wall, and the workspace gate does not use it: it has its own pair list.
- The no-tools marker is a required field (`packages/conversation/src/trust/no-tools.ts`). Tool, memory and brain text arrive as origin-tagged parts. The brain's two-speed rules carry over to a request desk (`loop/brain.ts:1-18`).
- Phone, SIP and `meet-` rooms go to separate guest hosts (`livekit/local.ts:129-131`, `stored-voice.ts:119`).
- Browser access is a named list gated by terminal approval (`control/ui/browser-operations.ts`). Pairing codes come only from the terminal (`control/ui/pairing.ts`).
