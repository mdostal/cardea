# Handoff to Epic 2 (Conversation Engine and Phone Calls)

This document hands off the standalone foundation epic (`cardea-s0-foundation`, phases F0 through F7) to Epic 2 (`cardea-s1-conversation-calls`). It states plainly what the foundation provides, what the next epic still owes, and what it must not assume.

## Handoff points

- **F0 to F3b merged and green, with the container check** → unblocks E2's hosting slice (compose and guide on the existing `Dockerfile`, with the notes recorded in F3b).
- **F4 merged with the plan audit complete** → unblocks E2's first adapters (`llm`, `stt`, `tts`, `numbers`, the phone `channel` adapter and the `voice_runtime` adapter), each with three providers (D24).
- **F6 merged with the three-adapter extension test** → unblocks E2's "bind a phone number" wizard step as three adapters.
- **F6b merged** → unblocks driving a receptionist from a chat (an MCP client, or Pantheon later) and every later epic's commands appearing on all three surfaces through the parity test.
- **F7 merged with `docs/handoff-epic-2.md`** → unblocks E2 planning (the first thing planned after this epic merges, using the same horizontal and vertical method).

## What the next epic builds

These items are work the core still owes on top of the foundation, not things the foundation provides:

- **Conversation safety (D38, D41, D42).** Three layers:
  1. Fixed rules stated up front that the other party cannot change: by type, `TrustedRules` come only from a `RulesProvider` fed by shipped code and operator settings, and everything else (caller speech, meeting chat, invite text, memory, tool results) is `origin`-tagged data (B4.29, B4.33).
  2. Hard limits in code outside the model: memory scope, tool access (`maxToolCalls` default 0) and required finite budgets (`ConversationLimits`: turns, duration, repeated replies, output length, silence, tokens, DTMF rate, cost; per-receptionist concurrency and per-contact rate reserved), with an `OutputGuard` before anything reaches `Transport`, forwarding only to operator-configured `targetId`s, a `terminate` kill path and contact assurance set by the channel (B4.30 to B4.32, B4.35).
  3. A monitor (`ConversationMonitor`) that watches a live conversation and can end it, hand it off or restart it, returning a `GuardVerdict`.
  The foundation reserves these types and rules (B4.28 to B4.36), keeps the fixed rules and recording block protected and audited (B5.24, B5.27), gates private memory on assurance and treats transcript and summary memory as data (B5.25, B5.26), and enforces scope on the memory read path (B5.17, B5.18, B5.20). **E2 implements the monitor per the monitor requirements and the 37-case adversarial catalogue (`docs/research/conversation-safety-test-catalogue.md`), and both are required for E2's acceptance.** The monitor observes the turn stream, audio and silence timing, DTMF, counters, guard verdicts and tool-call attempts, never sees the rules text or secrets, has no tools or memory, and acts through `terminate` and the engine; deterministic checks run inline on every turn, any model-based scoring is optional with a 300 ms budget and off the audio path; a verdict reaches the voice runtime before the next audio chunk and a kill lands within 500 ms; it fails closed (scripted safe line, then end with a take-message offer, and a health check refuses the call at session start when the monitor is unhealthy).
- **Adapter comparison (D34).** Several adapters of one capability are registered side by side, one active. The foundation reserves the `AdapterSelector` hook (B4.27). E2 builds the A/B runner that routes a share of sessions to a second adapter and the comparison metrics (latency to first audio, interruption handling, task success, safety score, cost per minute). TypeScript is preferred; a non-TypeScript framework (Pipecat) appears only behind an adapter as a supervised process.
- **Call outcomes and the first slice (D35, D39).** A call ends by forwarding to the operator or by taking a message. E2's first slice is the local talk-to-it channel on the operator's machine; no carrier work comes before it.
- **Library choices (D33), named here only.** Model providers through the Vercel AI SDK behind Cardea's own `llm` adapter; text channels through the Vercel Chat SDK behind the `channel` adapter (E4); mem0 and a generic MCP memory server as the first external memory adapters (E5); the A2A SDK for A2A exposure (E4). Existing receptionist projects are studied, not forked.
- **Operations.** Every new command is an operation and appears on the CLI, the API and MCP or on the exclusion list, with a reason per surface; an operation that changes safety-critical state is `approval_required` (D41); a secure secret-input path over MCP (elicitation) is needed before secrets are entered through a chat.
- **Public route injection and mounting.** The composition root calls `createPublicServer({ mount })` and mounts handlers that adapters describe with static route templates; the handler is resolved per request through the resolver, so a swap takes effect on the next request. The registry stops rejecting `routes` in that epic, in a reviewed change.
- **Receptionist binding.** A core function that looks up the receptionist from an opaque route id (never the slug, never a client claim) plus the provider's signature check; raw-body access for signature checks; WebSocket upgrade for media.
- **Drain-on-dispose in every real adapter.** One singleton instance per receptionist owns its sessions, and `dispose()` stops new work and lets live sessions finish.
- **`Transport` implementations.** Application implementations for the phone `channel` adapter (and later meeting joins): audio frames in and out as `AsyncIterable<Uint8Array>` with an `AbortSignal`.
- **In-memory call state.** `node:sqlite` is synchronous, so no store or audit write happens in the audio path; per-call state lives in memory and is written once at call end.
- **Later epics (not E2).** Channels epic (E4): A2A exposure (Agent Card, tasks; not in the foundation), Slack through the Chat SDK, contact identity linking by operator approval or verified proof (never by caller-id alone), shared memory across voice and text. Pantheon connectors (Consus, Portunus, Mnemosyne, Heimdall) are later, separate work and nothing in standalone Cardea runs on them.

## What it can rely on

- The safety contract types and the protected `safety` and `recording` blocks (B4.29 to B4.36, B5.24 to B5.27).
- The `approval_required` class with terminal approval (`cardea approve`) and `ApprovalsPort`, the `untrusted` envelope and the `read_sensitive` scope (F6b).
- The registry, descriptor (`descriptorVersion: 1`), scope, secret key grammar and `secrets.local`.
- The resolver with its `settings_revision` tracking and drain-on-dispose behaviour.
- The settings model, the `recording` block and the install-level `public_base_url`.
- The wizard framework and the three-adapter extension proof.
- The operations registry with the CLI, operator HTTP API and MCP surfaces and the parity test.
- The guarded public reader (`guardedPublicReader`) and `PublicEntry` on the optional `@cardea/conversation/public` subpath.
- The `memory` contract (keyed on contact; frozen since epic 5) with `memory.builtin`.
- `Transport`, `Turn` and `Reply` types.
- The empty public listener with its mount injection.
- The container image (`Dockerfile`) and `scripts/container-check`.
- `scripts/verify`, `scripts/gate-summary` and `scripts/check-pr-body`.

## What it must not assume

- `KnowledgeStore`-style methods beyond `put` and `get`.
- A jobs table.
- Any public route mounted by default.
- A frozen `llm` contract.
- A voice runtime implementation.
- A `channel` adapter of either kind (`message` or `live`).
- Any live recording behaviour.
- A `docker-compose` file or a published container image.
- A second `memory` or `secrets` adapter.
- An A2A route.
- That `node:sqlite` is imported anywhere outside `apps/receptionist/src/store/sqlite.ts`.
- That `dev` git history is free of host paths.
- That a `:slug` route parameter has been tested (the slug check for routes moves to E2).
- That the engine (`packages/conversation`) may use any Node built-in beyond `node:crypto` and `node:events` without a reviewed change.

## Three suites before contracts

For each of `numbers`, `channel`, `stt`, `tts` and `llm`, the conformance suite (built with `defineConformance` from `@cardea/conversation/testing`) is written against three providers first, and the capability contract freezes only after all three pass (D25: all three built, one live call to release).

## Dockerfile notes

- The foundation `Dockerfile` is Node-only (Node 24, non-root uid `10001`, read-only root filesystem, `/data` volume, no `curl` or `wget`).
- In E2 the image gains a second runtime and a supervised second process (Python for Pipecat).
- Follow-ups carried from F3b: local model weights on the volume and a writable cache path, a sized `tmpfs` for audio, egress to providers, and a published loopback port behind a proxy or a tunnel for webhooks.

## Voice runtime and recording notes

- **Voice runtime adapter (D31).** The foundation builds nothing here beyond the reserved `voice_runtime` id, the `Turn`, `Reply` and event types, and this handoff. E2 builds the adapter against two frameworks together: Pipecat (a Python sidecar process supervised inside the container) and LiveKit Agents (TypeScript). The conversation engine stays the brain and is called once per turn by the runtime. Open design question for E2, not a foundation deliverable: expose the engine as an OpenAI-compatible chat endpoint, so any voice runtime that can talk to an LLM endpoint can use Cardea as its brain. Speech-to-speech connectors and hosted voice platforms can be added later as further voice runtimes.
- **Recording (D26, D42).** The foundation stores and validates the `recording` block per receptionist (`audio_default`, unset until the wizard asks explicitly with "record" preselected; `per_call_override`; `announce`, always true when audio recording is on) with no effect, and changes to it are protected and audited. E2 implements it: the per-call toggle by the operator through the CLI, API and MCP, and by being told during a call. Rule: a caller's request to stop recording is honoured; a caller's request can never turn recording on or change any other setting (guest input is data); the only conversation-side control is the monotonic `RecordingControl.stop` port. Every recording state change is audited; consent wording and retention per place are checked before the first real call.
