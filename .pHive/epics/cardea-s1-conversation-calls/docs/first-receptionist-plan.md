# First working receptionist: plan for the weekend slice

Status: agent-ready plan, 2026-12-12. Epic `cardea-s1-conversation-calls`, slice `weekend_slice` in `epic.yaml`. Decisions: D17, D21 to D26, D31, D34, D35, D38 to D45. Stories: `.pHive/epics/cardea-s1-conversation-calls/stories/s1-*.yaml`.

## 1. Goal

By the end of the weekend one receptionist, set up end to end through the Cardea wizard on the operator's own machine, does three things:

1. **Talks by voice with no phone number.** The operator opens a page in a browser on the same machine, speaks, and the receptionist answers aloud. A text version, `cardea talk <slug>`, is the fastest local test and the fixture for scripted conversation tests.
2. **Takes a real phone call.** It has a number, answers, holds a screening conversation, then forwards the call to the operator's configured number or takes a message.
3. **Is set up by the wizard.** Carrier account, number, model provider, voice, public address and recording default are all steps of the wizard, with each secret asked for at the moment it is needed (D45). Nothing is arranged beforehand.

It wraps what exists (D29, D33) and builds only the glue, the screening policy and the safety rules. Meetings come right after and are not in this slice (D35).

Definition of done for the weekend: the acceptance checklist in `s1-wizard-e2e` is ticked in its PR, with `scripts/verify` green and the three manual "talk to it" checks recorded (terminal, browser voice, one real call).

## 2. Architecture

### 2.1 Components

```mermaid
flowchart LR
  subgraph Callers
    T[Operator in terminal]
    B[Operator in browser on this machine]
    P[Phone caller]
  end
  subgraph Providers[Existing services, wrapped]
    TW[Carrier: Twilio voice, numbers, ConversationRelay]
    LK[LiveKit dev server and Agents worker]
    LLM[LLM providers via Vercel AI SDK]
    CF[Tunnel: cloudflared quick tunnel]
  end
  subgraph App[apps/receptionist]
    CH[channel adapters: console, phone.twilio]
    VR[voice_runtime adapters: carrier_speech, livekit]
    NUM[numbers.twilio]
    POL[ScreeningPolicy and ActionGate]
    OUT[CallOutcome, messages, call records]
    WIZ[Wizard steps from adapter descriptors]
    OPS[Operations: CLI, API, MCP]
    LA[llm adapters: openai, anthropic, google, openai-compatible]
  end
  subgraph Eng[packages/conversation]
    LOOP[Turn loop: ModelInput, limits, OutputGuard, actions]
    MON[Deterministic monitor]
    MEM[memory contract, builtin]
  end
  T --> CH
  B --> LK --> VR
  P --> TW --> VR
  TW -. webhook and WebSocket through .-> CF
  CH --> LOOP
  VR --> LOOP
  LOOP --> LA --> LLM
  LOOP --> MON
  LOOP --> MEM
  POL --> LOOP
  LOOP --> OUT
  NUM --> TW
  WIZ --> NUM
  WIZ --> LA
  OPS --> OUT
```

The engine never imports an HTTP, WebSocket, carrier, LiveKit or AI SDK type. Everything with a name from the receptionist's world (screening, forward targets, messages) is in the application.

### 2.2 Inbound call through carrier-run speech

The carrier does speech-to-text and text-to-speech; Cardea receives text turns over a WebSocket and answers with text.

```mermaid
sequenceDiagram
  autonumber
  participant C as Caller
  participant TW as Carrier (Twilio)
  participant PUB as Cardea public listener (via tunnel)
  participant PH as channel.phone.twilio
  participant RT as voice_runtime.carrier_speech
  participant EN as Engine turn loop
  participant LL as LLM adapter
  participant ST as Messages and memory
  C->>TW: dials the receptionist's number
  TW->>PUB: POST voice webhook, signed
  PUB->>PH: verify signature, route id to receptionist, contact from caller number
  PH-->>TW: TwiML Connect ConversationRelay, wss URL, greeting, recording notice
  TW->>RT: WebSocket upgrade (signature checked), setup message
  RT->>EN: createConversation(contact, limits, rules)
  loop each caller utterance
    TW->>RT: prompt (caller speech as text)
    RT->>EN: Turn (origin party)
    EN->>LL: ModelInput (TrustedRules + context parts), no tools
    LL-->>EN: say + proposed action
    EN->>EN: ActionGate, limit counter, monitor, OutputGuard
    EN-->>RT: ReplyEvent reply
    RT-->>TW: text tokens, last true
    TW-->>C: spoken reply
  end
  alt caller fits and operator target is configured
    EN-->>RT: end, outcome forward(targetId)
    RT-->>TW: text "connecting you", then end with handoff data
    TW->>PUB: POST action URL with handoff data
    PH-->>TW: TwiML Dial operator number (whisper accept)
    alt operator answers and accepts
      TW-->>C: bridged to operator
    else no answer, busy or declined
      TW->>PUB: POST dial result
      PH-->>TW: TwiML Connect ConversationRelay in take-message mode
    end
  else caller does not fit, or forward failed, or a limit was hit
    EN-->>RT: end, outcome take_message(fields)
    RT-->>TW: closing line, then end
  end
  EN->>ST: post-call code writes message, summary (provenance summary), call record
```

Twilio carries the audio, so Cardea has no media code, no UDP and no SIP in this path, and the same engine runs every turn.

### 2.3 Local voice on the machine

`cardea start` supervises a LiveKit dev server and a LiveKit Agents worker, and serves one small page on the operator listener (loopback only). The page uses `livekit-client` from `node_modules`, a short-lived token minted for the room, and the browser microphone. The worker uses LiveKit plugins for speech-to-text and text-to-speech and overrides the agent's LLM node so each final transcript calls the engine (`TurnHandler`) and the engine's reply text is what gets spoken. Later the same runtime takes phone calls through LiveKit SIP.

## 3. Reused versus built, per component

Versions are not asserted here. Each row names the package; the implementing agent verifies the current version, licence and API at build time and records them in the PR.

| Component | Reused (verify at build time) | Cardea builds |
|---|---|---|
| Model access | `ai` (Vercel AI SDK) with `@ai-sdk/openai`, `@ai-sdk/anthropic`, `@ai-sdk/google`, `@ai-sdk/openai-compatible`; its mock model in tests | `LlmAdapter` contract (engine), one wrapper file importing `ai`, four adapters, prompt rendering, no-tools rule |
| Turn loop | `zod` (already the engine's peer) | `createConversation`, limit counter, guard pipeline, action validation, deterministic monitor |
| Carrier speech | Twilio ConversationRelay (service), `twilio` Node SDK (webhook signature check, TwiML, REST), `ws` or `@fastify/websocket` | Message codec, `voice_runtime.carrier_speech`, `channel.phone.twilio`, forward and fallback TwiML |
| Numbers | `twilio` Node SDK REST | `NumbersAdapter` contract, `numbers.twilio`, wizard steps |
| Public address | `cloudflared` quick tunnel (needs no account), alternatively the operator's own https address | `TunnelProvider` port, supervisor, wizard step, rebind on start |
| Local voice | `@livekit/agents`, a LiveKit speech plugin pair (OpenAI first), `@livekit/agents-plugin-silero` for voice activity, `livekit-server-sdk` for tokens, `livekit-client` for the page, `livekit-server` in dev mode | `voice_runtime.livekit`: supervisor, engine bridge (LLM node), page, event mapping |
| Phone normalisation | `libphonenumber-js` | Contact id derivation |
| Wizard, CLI, config | `@clack/prompts`, `commander`, `zod` (foundation) | Adapter wizard steps only |
| Memory | Cardea's built-in SQLite memory (foundation) | Post-call summary writer |
| Control surfaces | Foundation operations layer, API and MCP | New operations (messages, calls, numbers) |
| Not built | Pipecat, further carriers, SIP, calendar, meetings, STT/TTS adapter triples | Listed in section 8 |

## 4. Adapter contracts

Engine types (`packages/conversation`) and application types (`apps/receptionist/src/contracts/`). Foundation types (`Turn`, `Reply`, `ReplyEvent`, `TurnHandler`, `ContactRef`, `ConversationLimits`, `OutputGuard`, `TrustedRules`, `ModelInput`, `GuardVerdict`, `ConversationMonitor`, `Transport`, `NoToolsMarker`) are used as the foundation outline specifies.

```ts
// engine: the model port. Untrusted text only ever reaches it inside ModelInput.context.
interface HistoryMessage { role: "party" | "assistant"; text: string }          // refinement, see story s1-contracts
interface LlmRequest<T> { input: ModelInput; history: readonly HistoryMessage[]; schema: ZodType<T>;
  maxOutputTokens: number; timeoutMs: number; signal: AbortSignal; noTools: NoToolsMarker }
interface LlmResponse<T> { value: T; usage: { inputTokens: number; outputTokens: number };
  finishReason: "stop" | "length" | "filtered"; model: string }
interface LlmAdapter { readonly id: string; generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> }   // throws LlmError
type LlmError = { kind: "timeout" | "rate_limit" | "auth" | "unavailable" | "invalid_output"; retryable: boolean }

// engine: what a turn produces. Forward targets are ids the operator configured, never numbers.
type Action = { type: "forward"; targetId: string }
  | { type: "take_message"; message: { callerName?: string; callbackNumber?: string; reason?: string; note?: string } }
  | { type: "end"; reason: "completed" | "caller_request" | "no_fit" };
interface TurnDecision { say: string; action: Action | null; facts?: Record<string, string> }   // facts: caller-stated, untrusted
type ActionGate = (action: Action, state: ConversationState) => Action;          // application hook, may downgrade
```

```ts
// application: channels. One adapter capability, two kinds (D32).
interface ConversationHost { begin(init: { channelSessionRef: string; contact: ContactRef; mode?: "screen" | "message_only" }): Promise<LiveConversation> }
interface LiveConversation { readonly sessionId: string; readonly handler: TurnHandler; readonly signal: AbortSignal;
  tick(): GuardVerdict | undefined; outcome(): ConversationOutcome | undefined; finish(how: EndHow): Promise<CallOutcome> }
interface ChannelAdapterBase { readonly traits: ChannelTraits; run(host: ConversationHost, signal: AbortSignal): Promise<void>; dispose(): Promise<void> }
interface MessageChannelAdapter extends ChannelAdapterBase { readonly traits: ChannelTraits & { kind: "message" } }
interface LiveChannelAdapter extends ChannelAdapterBase { readonly traits: ChannelTraits & { kind: "live" };
  forward(sessionId: string, target: ResolvedTarget, mode: "cold" | "warm"): Promise<ForwardResult> }   // ResolvedTarget is built by core from the operator's settings

// application: voice runtimes. Wrap a framework; the engine stays the brain.
interface RuntimeCapabilities { warmTransfer: boolean; audioRecording: boolean; bargeIn: boolean; textOnlyTurns: boolean }
type RuntimeEvent = { type: "first_audio"; atMs: number } | { type: "barge_in"; heardText?: string } | { type: "silence"; ms: number } | { type: "ended"; by: "caller" | "engine" | "carrier" | "error" };
interface VoiceRuntimeAdapter { readonly runtimeId: string; readonly capabilities: RuntimeCapabilities;
  attach(s: { sessionId: string; contact: ContactRef; conversation: LiveConversation; onEvent(e: RuntimeEvent): void }): Promise<void>;
  terminate(sessionId: string, reasonCode: string, opts?: { speak?: string }): Promise<void>;   // idempotent, audio cut at once, resolves within 500 ms (B4.32)
  dispose(): Promise<void> }                                                                  // drains live sessions first

// application: numbers.
interface NumberOffer { offerId: string; e164: string; locality?: string; monthlyPrice?: { amount: string; currency: string }; capabilities: { voice: boolean } }
interface OwnedNumber { numberId: string; e164: string; boundTo?: string }
interface NumbersAdapter { connect(): Promise<{ accountLabel: string; trial: boolean }>;
  search(q: { country: string; areaCode?: string; contains?: string; limit: number }): Promise<NumberOffer[]>;
  buy(offerId: string): Promise<OwnedNumber>; list(): Promise<OwnedNumber[]>;
  bind(numberId: string, b: { voiceUrl: string; statusUrl?: string }): Promise<void> }
```

```ts
// application: screening policy. Fixed rules + operator segments + questions + decision.
interface ScreeningConfig { receptionistName: string; operatorSegments: readonly string[]; fitCriteria: readonly string[];
  questions: readonly { id: string; ask: string; required: boolean }[]; forwardTargets: readonly { id: string; label: string }[];
  greeting: string; closingLines: { forwarded: string; messageTaken: string; limit: string } }
interface ScreeningPolicy { rules(): TrustedRules;                      // built only through the RulesProvider
  gate: ActionGate;                                                     // forward only if required questions answered and the target id is configured; otherwise take_message
  openingLine(mode: "screen" | "message_only"): string }

// application: how a call ended and what is kept.
type CallOutcome =
  | { kind: "forwarded"; targetId: string; mode: "cold" | "warm" | "simulated"; reached: "yes" | "no" | "unknown" }
  | { kind: "message_taken"; messageId: string; why: "no_fit" | "forward_failed" | "operator_unavailable" | "limit_reached" | "caller_chose" }
  | { kind: "ended"; why: GuardReasonCode | "caller_hung_up" | "completed" };
interface MessageRecord { id: string; contactId: string; callerName?: string; callbackNumber?: string; reason?: string; note?: string;
  summary: string; summaryProvenance: "summary"; createdAt: string; readAt?: string }   // caller-derived fields are untrusted data
```

## 5. The wizard as the operator sees it

`cardea init` (or `cardea receptionist add`) runs these steps. Every secret is typed into a masked prompt at the moment a step needs it and goes only to `secrets.local`. Steps with nothing to do are skipped.

1. **Who.** Slug, brand, one-line blurb (the foundation's three questions).
2. **Model.** Pick OpenAI, Anthropic, Google or "my own OpenAI-compatible endpoint". A pinned default model is suggested; the key is asked for (masked) with the provider's key page printed. The verify step makes one tiny test call, after the operator agrees.
3. **Screening.** What do you do (segments), who is a fit, the three default questions (name, company, reason) with edit, the greeting.
4. **Who gets the call.** A label and a number for the forward target (validated and normalised), and what to do when it is not answered (always: take a message).
5. **Recording.** The explicit question with "record" preselected. The wizard says plainly: phone calls can be recorded as audio through the carrier; browser voice keeps a transcript only. An announcement is always spoken when audio is on.
6. **How people reach it.** Terminal text is always on. Choose browser voice on this machine (LiveKit) and/or a phone number.
7. **Browser voice** (if chosen). Fetch the pinned dev server binary into the instance home, after a yes, checking its checksum before it can run; speech provider (OpenAI first) reusing the model key by copying it into the runtime's own secret after a yes.
8. **Phone number** (if chosen). Connect the Twilio account: open the sign-up page if there is none, then ask for the account id and token (masked). Search by country and area code, show up to five offers with the monthly price the carrier returns, buy one after a typed confirmation, or pick a number already on the account.
9. **Public address.** Start a cloudflared quick tunnel (fetched and verified into the instance home if absent), show the address, check it answers, store it as `public_base_url`, then bind the number's voice webhook. A stable address of the operator's own is the alternative answer.
10. **Review.** One page: what will be created, which numbers will be charged monthly, what is stored where.
11. **Apply and verify.** One transaction with rollback; then checks: model call, account fetch, tunnel reachable, webhook bound. It ends with the three next commands: `cardea talk <slug>`, `cardea start` (then open the printed local voice link), and "call <number> from any phone".

A quick tunnel's address changes on each start, so `cardea start` re-binds the number automatically. That is a stated limit of the weekend setup, solved later by a stable address.

## 6. Weekend sequence: three parallel tracks

Waves run by dependency depth; agents start a story as soon as its `depends_on` stories have merged to `dev`. Foundation stories land in parallel from the foundation epic; each S1 story states what it needs (`needs_foundation`) and the seam it uses until that story merges.

| Track | Stories in order | Ends in |
|---|---|---|
| A Brain and outcomes | `s1-contracts`, `s1-engine-turn-loop`, `s1-screening-policy`, `s1-console-channel`, `s1-call-outcomes`, `s1-call-records-ops` | `cardea talk` works; messages are listed |
| B Models, safety, voice | `s1-llm-ai-sdk`, `s1-safety-minimum`, `s1-livekit-runtime`, `s1-recording-minimum` | Browser voice; safety tests green |
| C Phone | `s1-public-endpoint-binding`, `s1-tunnel`, `s1-numbers-twilio`, `s1-carrier-speech-runtime`, `s1-phone-twilio` | A scripted fake call passes; a real call can be placed |
| Converge | `s1-wizard-e2e` | Wizard builds all of it; acceptance checklist |

Critical path to a live call: `s1-contracts`, then `s1-engine-turn-loop` (with `s1-screening-policy` and `s1-llm-ai-sdk` beside it), then `s1-console-channel` (it holds the real `ConversationHost`), then `s1-phone-twilio` (its handlers are written earlier against the stub host from `s1-contracts` and the fake carrier from `s1-carrier-speech-runtime`), then the first real call through the development launcher. The wizard path adds `s1-public-endpoint-binding`, which waits for foundation `f3-listeners-auth`, `f4-registry-resolver` and `f2-store-migrate`, and `s1-wizard-e2e`, which waits for the foundation wizard (`f6-wizard-plan-runner`, `f6-apply-rollback`) and for every other S1 story: those are the long poles. The short route that does not wait for them is the development launcher in `s1-phone-twilio` (section 7, risk 1).

Suggested pacing: first hours, contracts and the turn loop (A), the AI SDK wrapper (B) and the tunnel and numbers cores (C) in parallel; then the console channel and the carrier runtime; a scripted fake call and a scripted console conversation both green by the end of the first day; the first real call attempt through the development launcher early on the second day; local browser voice, recording and the wizard composition follow, and the acceptance run is last.

Shared files: the engine `src/index.ts` (each story appends its own export lines), `apps/receptionist/src/core/main.ts` and `apps/receptionist/src/cli/main.ts`. Only `s1-public-endpoint-binding` edits `core/main.ts`: it adds a static start-hook list (`src/core/start-hooks.ts`), and tunnel, LiveKit and phone each add one line there. Stories that touch the same shared file are serialised in wave order.

## 7. Risks: what could stop a live call by Sunday, and the fallback

1. **Foundation not merged in time** (registry and resolver, listeners, wizard runner). Fallback: `s1-phone-twilio` ships a development launcher (`cardea dev-phone`, flag-and-file driven, secrets from the environment) that mounts the same handlers without the registry, so a real call can happen; the wizard path follows when the foundation lands. The launcher is removed or hidden once `s1-wizard-e2e` merges.
2. **Carrier account friction.** New accounts can be on trial (calls only to verified numbers, a spoken trial notice) or held for review; a feature such as ConversationRelay may need enabling. The wizard checks and says so. Fallback: connect an existing account, or upgrade it, in the same step; the voice and console paths still meet goal item 1. Telnyx is a follow-up, not a fallback for this weekend.
3. **Public address.** A quick tunnel can be rate limited or blocked and its address changes per start. Fallback: the same step accepts the operator's own https address; `TunnelProvider` allows a second implementation.
4. **Carrier protocol surprises** (the WebSocket handshake signature, whether speech finishes before the session ends, interruption behaviour). Fallback: the first task of `s1-carrier-speech-runtime` and `s1-phone-twilio` is a recorded manual spike against a real call to fix the codec; a reserve plan is a turn-per-webhook speech-gather loop on the same contracts, slower but simple. Not in the slice, ready to promote.
5. **Turn latency** (non-streaming model reply plus carrier speech: seconds of dead air). Fallback: a small fast default model, a short filler phrase after a set delay, and streaming replies as the first follow-up. Slow but working counts for the weekend.
6. **Forwarding lands in the operator's voicemail** (counted as "answered"). Mitigation: the operator leg is a whisper screen, "press 1 to accept"; no accept means forward failed, and the caller is returned to take-message mode. Warm transfer is later.
7. **Local voice stack** (dev server binary, the native media package under an install that skips scripts, Node plugin gaps). Fallback: ship terminal and phone first and keep voice as the Sunday stretch; if it fails, a browser-speech page (built-in speech recognition and synthesis against the same turn endpoint) is the reserve for goal item 1.
8. **Structured model output differs by provider** (tool-call mode versus JSON mode, which also touches the no-tools rule). Fallback: one repair retry, then a scripted safe line and take-message; contract tests with the SDK's mock model pin the behaviour.
9. **Only the code-enforced safety subset is proven** (21 of the 37 cases). Mitigation: conservative default limits, a short maximum duration, the forward target fixed by the operator, hold-by-default posture; the model-dependent and monitor cases are the first follow-up and stay required before the release (D38).

## 8. Deliberately deferred

Pipecat sidecar and the container's second runtime; Telnyx and Plivo (their `numbers` and phone adapters, to meet D24's "three" with real adapters; the contract suites and the one-live-call rule of D25 are how the slice stays honest); LiveKit SIP phone calls and warm transfer; streaming replies; the full 37-case suite across every runtime and model pair; calendar fallback booking; joining meetings; three speech-to-text and three text-to-speech adapters and local speech models; audio recording on the browser path; per-call cost metering and the cost study (D40); the receptionist for the operator's own agent platform (D39 step two) is configuration on top of this slice.

The engine keeps `llm` the only model capability it declares for now; speech settings live inside the voice runtime's settings this weekend because the carrier and the LiveKit plugins own them. Splitting them into `stt` and `tts` adapters comes with Pipecat.

## 9. How A/B comparison slots in

D34 asks for runtimes that can be chosen and compared. The slice does not build the runner. It builds what the runner needs:

- Each runtime is a `voice_runtime.*` adapter selected per receptionist in settings, so `AdapterSelector` (foundation, default returns the configured id) can later route a share of sessions.
- Every runtime emits the same `RuntimeEvent` stream, including `first_audio` timing and `barge_in`.
- The call record stores `runtimeId`, `modelId`, the rules hash and counters, the inputs to the later safety score and cost per minute.
- The scripted console conversations are the scenario library: the same recorded caller turns replay through any runtime's fake client.
- Follow-up stories (listed as `later` in `epic.yaml`): `ab-runner-metrics`, `adversarial-suite` across runtime and model pairs, Pipecat, the second carrier.

## 10. Rules every story follows

- Process: a feature branch `feat/cardea-s1-<story-id>`, a pull request to `dev` that names its ticket in the body, `scripts/verify` run locally and its tail pasted in the PR, the Pantheon gate summary block, and the review closer merging after an approved reviewer verdict (D43, D44). No GitHub Actions and no workflow file.
- Local gate (D44): the exact commands are in each story. Voice and phone stories carry a scripted fake so `scripts/verify` exercises them with no network, plus a manual "talk to it" check recorded in the PR.
- Providers (D45): no story lists an account or a key as something the operator arranges first. A story that needs a provider adds the wizard step that obtains it.
- Hygiene: no host paths, personal names, real numbers, real domains or secrets in fixtures; numbers use the reserved fictional range, domains use `example.com`.
- Engine boundary: new engine files import only relative modules, `zod`, `node:crypto` and `node:events`; no clock, network or process access except through injected ports.
