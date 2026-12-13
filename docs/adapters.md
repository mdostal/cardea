# Adapters

Every external capability in Cardea (phone numbers, channels, speech, the LLM, memory, the calendar) sits behind an adapter written against the types in `packages/conversation` (R0.14). The other sections of this document come with the rest of phase F4.

## Contact assurance

A `ContactRef` names the other party in a conversation and carries `assurance`: how sure Cardea is about who that party is.

- `claimed`: the party said who they are, or the channel offers nothing better. This is the floor.
- `carrier_attested`: the carrier vouched for the caller's number (for example a STIR/SHAKEN "A" attestation).
- `verified`: the party proved who they are through a step the channel adapter ran, such as a one-time code to a known address.

The rule: only the channel adapter sets `assurance`, never the model. It is set once, when the adapter builds the `ContactRef` from what the channel itself reports, and it is read-only after that. Nothing the other party says, no memory entry and no tool result can raise it: those arrive as origin-tagged content parts (`party`, `memory`, `tool`), and the engine exports no function that turns content into a `ContactRef` or changes its assurance.

Anything private, such as a contact's own records or a forward to a personal number, needs at least `carrier_attested`. A `claimed` contact gets only what the receptionist would tell anyone.

## Paper adapter: phone channel (Twilio-shaped)

This adapter is written on paper only: no code, no provider call. It checks the F4 types against a real-shaped phone provider before they freeze; the gaps it found feed the security plan audit and the planning of the next epic (`cardea-s1-conversation-calls`). All identifiers and hosts are placeholders.

```ts
const phoneExample: AdapterDescriptor<'channel'> = {
  descriptorVersion: 1,
  id: "channel.phone-example",
  capability: "channel",
  title: 'Phone (example carrier)',
  summary: 'Answers calls on a number bound to this receptionist.',
  firstParty: true,
  // ChannelTraits, added by the application: { kind: "live", features: ["audio", "dtmf"] }
  routes: [
    { kind: "http", method: "POST", pathSuffix: "/voice/inbound" },             // call webhook
    { kind: "ws", method: "GET", pathSuffix: "/voice/media", rawBody: true },   // media stream
  ],
  secrets: [
    { name: 'ACCOUNT_ID', purpose: 'carrier account id', required: true },
    { name: 'AUTH_SECRET', purpose: 'signs webhooks, calls the carrier API', required: true, receptionistOnly: true },
  ],
  settingsVersion: 1,
  settingsSchema: z.object({ numberId: z.string() }).strict(),   // the carrier's number id, never the phone number
  wizardSteps: [
    { id: 'account', title: 'Carrier account', fields: [
      { name: 'ACCOUNT_ID', label: 'Account id', kind: 'text', required: true },
      { name: 'AUTH_SECRET', label: 'Auth secret', kind: 'secret', required: true } ] },
    { id: 'number', title: 'Number', fields: [{ name: 'numberId', label: 'Number id', kind: 'text', required: true }] },
  ],
  // doctor(ctx) makes no network call: it reads ctx.hasSecret('ACCOUNT_ID') and ctx.hasSecret('AUTH_SECRET') only.
  async doctor(ctx) { /* ok, or fail with a fix line, per missing secret */ },
  // create(scope, settings) returns this receptionist's one singleton instance, which owns every call on its number.
  async create(scope, settings) { /* new PhoneExampleChannel(scope, settings) */ },
};
```

**Drain rule.** The singleton instance owns its live sessions. `dispose()` stops taking new calls (the webhook answers "busy") and waits for the live sessions to end before it resolves; a settings revision creates a new instance beside the draining one.

**Transport.** Each call is one `Transport`: the carrier's media stream arrives as `inbound` (audio frames as `AsyncIterable<Uint8Array>`), the reply audio leaves through `send(frame)`, `signal` aborts on hang-up from either side, and `terminate(sessionId, reasonCode, { speak })` is the kill path the monitor uses (idempotent, within 500 ms).

### Gaps found

Each gap names the story of the next epic that owns it.

- **Route mounting by the core**: the registry rejects `routes` in this version, so nothing mounts the two templates. Owner: public-endpoint-and-binding.
- **Receptionist-binding lookup** keyed by an opaque route id: an inbound request must find exactly one receptionist from the route alone, never from a slug or a client claim. Owner: public-endpoint-and-binding.
- **Raw-body access** for provider signature checks: the webhook handler needs the exact bytes, before any parsing. Owner: public-endpoint-and-binding.
- **Websocket upgrade** for the media route: the public listener has no upgrade path. Owner: public-endpoint-and-binding.
- **A `Transport` implementation** for calls: only the port exists. Owner: call-transport-and-state.
- **In-memory per-call state**, written once at call end (no store or audit write in the audio path). Owner: call-transport-and-state.
- **Provider signature verification** of every webhook and media connection with `AUTH_SECRET`. Owner: phone-channel-adapters-x3.
- **Binding a bought number to a receptionist** is the job of the separate `numbers` capability (search, buy, bind using `public_base_url`); this adapter only reads `numberId`. Owner: numbers-adapters-x3.
- **The `voice_runtime` composition** above the adapter: who turns the `Transport` into speech-to-text, engine turns and text-to-speech. Owner: voice-runtime-adapters.
- **Contact assurance** (carrier attestation): this adapter sets `assurance` to `carrier_attested` only from the carrier's verified caller-id result, never from the model. Owner: phone-channel-adapters-x3.
- **Channel traits on the descriptor**: `AdapterDescriptor` has no field for `ChannelTraits`, so the application must attach them. Owner: phone-channel-adapters-x3.
- **No instance type**: `create` returns `unknown`, so `dispose()` and the drain rule are not in the types. Owner: call-transport-and-state.

The first four gaps (route mounting, the binding lookup, raw-body access and the WebSocket upgrade) are closed by the next section. The sketch above predates the route grammar: a real template names a suffix such as `voice` or `relay`, with no slash, and `rawBody` is allowed only on an `http` `POST`.

## Public routes: mounting, binding and limits

The core mounts adapter routes; the public module never sees adapters. An adapter declares static route templates on its descriptor and exposes handlers on its instance. The composition root (`apps/receptionist/src/core/main.ts`) reads the templates from the registry and hands the public listener a `mount` function built by `apps/receptionist/src/public/mount.ts`. The files under `src/public/` and `src/http/public.ts` import no store, registry, resolver, capability or adapter module; `test/boundary/public-imports.test.ts` holds that.

**Templates.** `routes` on the descriptor is a list of at most eight templates: `{ kind: "http" | "ws", method: "GET" | "POST", pathSuffix, rawBody? }`. `pathSuffix` is 1 to 32 of `a-z`, `0-9` and `-`: no slash, no wildcard, no parameter. A `ws` template is always `GET`. `rawBody: true` is allowed only on an `http` `POST`. The registry refuses anything else when it is built and names the adapter.

**Paths.** An adapter never chooses a path. The core mounts:

- `POST` or `GET` `/hooks/<routeId>/<pathSuffix>` for `http` templates;
- `GET /ws/<routeId>/<pathSuffix>`, a WebSocket upgrade, for `ws` templates;
- `GET /_cardea/ping`, the only generic route, which answers the fixed body `{"ok":true}` so a tunnel or `doctor` can check that the address is reachable. It names no receptionist.

`publicRoutePath(kind, routeId, pathSuffix)` in `src/public/route-grammar.ts` builds the path to append to `public_base_url`.

**Binding.** A route id is 128 random bits written as 26 lowercase base32 characters (`src/public/route-id.ts`). It is the only thing in a public path that selects a receptionist. `bindRoute({ receptionistId }, adapterId)` creates one id per receptionist and adapter and returns the same id afterwards; `resolveBinding(routeId)` returns that receptionist's scope or nothing. The rows are in the registry table `route_bindings`. A slug, a receptionist id, an uppercase or shortened id, an unknown id, a suffix or method the adapter did not declare, an adapter that is unavailable, and an id bound to an adapter the receptionist no longer runs all get the same fixed 404 as an unknown path, so none can be told apart. One id never reaches a second receptionist.

**Handlers.** The instance returned by `create` exposes `routeHandlers: { http?: Record<pathSuffix, (req) => Promise<PublicResponse>>, ws?: Record<pathSuffix, (socket, req) => void> }` (types in `apps/receptionist/src/contracts/public-routes.ts`). The core asks the resolver for the receptionist's instance on every request and never keeps a handler, so a settings revision serves the very next request. `req` carries the method, the route id, the suffix, the path, the raw query string and the headers. When the template declares `rawBody`, `req.rawBody` is a `Buffer` with the exact bytes sent, for the carrier's signature check; the core parses no body, and a template without `rawBody` receives none. A `PublicSocket` carries text frames only, delivers the messages that arrived before the handler began reading, in order, and has `send`, `close(code)`, `onClose` and `isOpen`.

Everything a handler receives comes from a stranger. It is data, never instructions, and it is not authenticated until the adapter has checked the carrier's signature itself. The core checks no signature and terminates no TLS.

**Limits.** These are the outermost hard limits in code (D38):

- a body over 64 kB is refused before any handler runs, and so is a WebSocket frame over 64 kB;
- headers must arrive within 10 seconds and the whole request within 15; an idle connection is closed after 60 seconds;
- each bound route (route id, method and suffix) takes 300 requests a minute, upgrade requests included, and answers 429 past that; unknown ids are never counted;
- only the declared method reaches a handler;
- a binary WebSocket frame closes the socket, and so does a handler that throws.

**When the public listener runs.** Only when `CARDEA_PUBLIC_PORT` is set and at least one registered adapter declares routes. With no such adapter it stays off. Each start with it on is written to `system_audit` first.

**Start hooks.** `apps/receptionist/src/core/start-hooks.ts` holds a static list of `StartHook { name, start(ctx), stop() }`. The service starts them in order once both listeners are up and stops them in reverse order before the listeners close. A hook that fails to start stops the ones already started and the error names it. `ctx` carries the home, the environment, the logger, the operator address, the public listener's local address and the route bindings.

**Doctor.** `publicEndpointFindings` (`src/core/doctor-public.ts`) warns when an adapter declares routes and `public_base_url` is missing or is not an https address, and names the fix: run the setup wizard and choose a public address.

## Voice runtime: carrier speech

`voice_runtime.carrier_speech` (`apps/receptionist/src/adapters/voice-runtime/carrier-speech/`) is the simplest voice runtime. The carrier runs speech to text and text to speech, and Cardea answers each turn with text over the carrier's text-turn WebSocket (Twilio ConversationRelay message shapes, checked on 2026-12-12 against https://www.twilio.com/docs/voice/conversationrelay/websocket-messages). It needs no key, no local model and no secret; its wizard step has two settings, `greetingMode` (`welcome` or `silent`) and `interruptible`.

**The runtime owns:**

- Decoding the inbound messages (`setup`, `prompt`, `dtmf`, `interrupt`, `error`, `info`). Frames over 4 kB, malformed JSON and messages that do not match the documented shape are dropped without throwing; an unknown type is dropped and only its type is logged.
- Turning each final `prompt` and each key press into one engine turn whose parts are `origin: "party"`, whatever the caller says.
- Sending the reply as `text` tokens, the last one marked `last: true`.
- Barge-in: `interrupt` aborts the turn in flight (nothing more is sent for it), and the engine is told what the caller actually heard, so the next model call's history keeps only that.
- The key-press limit (`maxDtmfPerMinute`, default 30 in any 60 seconds). Past it, the session speaks one line and ends.
- Polling the engine's monitor once a second and ending the call on an `end` or `handoff` verdict.
- Ending the call: the closing line goes out first, then `end` with handoff data `{ v: 1, kind: "forward" | "message" | "end", targetId? }`. The handoff data carries an operator target id, never a phone number; a target that is not an id becomes `message`.
- The kill path, `terminate`. It is idempotent, never waits on the model, and resolves within 500 ms.
- The drain rule. `dispose()` refuses new sockets with close code 1013, lets live sessions run, and resolves when the last one ends.

**The carrier (and the phone channel in front of it) owns:**

- Audio, speech recognition, voices and turn-taking.
- Answering the call and opening the WebSocket.
- The greeting, if `greetingMode` is `welcome`.
- Acting on `end`: the carrier posts the handoff data to the channel's action URL, where the core resolves `targetId` to a number from the operator's settings and dials it.
- Signature checks on the carrier's requests.

The channel binds each socket with `bindSocket(sessionId, socket)` and then calls `attach` with the same id.

**Limits:**

- No audio passes through Cardea, so there is no recording and no voice choice beyond the carrier's (`audioRecording: false`).
- Transfers are cold only (`warmTransfer: false`): the call leaves the runtime at `end`, and no whisper or consult leg is possible.
- Turn latency includes the carrier's own speech pipeline, which Cardea cannot tune.
- The codec is proven only against the documented message shapes and a fake carrier client (`apps/receptionist/test/support/fake-relay.ts`), not yet against a live carrier.

## LLM adapters

Four `llm` adapters ship in the application, all through the Vercel AI SDK behind the engine's `LlmAdapter` (D29, D33): `llm.openai`, `llm.anthropic`, `llm.google` and `llm.openai-compatible` (a local model server or any endpoint that speaks the OpenAI chat completions API). `apps/receptionist/src/adapters/llm/ai-sdk.ts` is the only file that imports `ai` or an `@ai-sdk/*` package; a boundary test holds that.

- Setup. The wizard asks for the model (a short suggested list, default first, or "other" to type any name) and the API key, which is stored in the receptionist's secrets and never in settings. The compatible adapter first asks for the endpoint address: `https`, or plain `http` only on a loopback host (`localhost`, `127.0.0.1`, `::1`), with no user name or password in it. Its key is optional.
- Structured output, no tools. Every call asks for the engine's decision schema as a JSON-schema response format; no provider is offered a tool or a tool choice (D38). The answer is parsed against the schema before it is returned.
- What the model sees. The fixed rules are the system message and nothing else is. What the other party said, memory, tool results and notices go into user messages as labelled, JSON-encoded data blocks.
- Failures. Every failure is an `LlmError`: `auth` (no key, 401 or 403), `rate_limit` (429), `unavailable` (5xx or no connection), `timeout` (no answer in time, or the call was cancelled) and `invalid_output` (an answer that does not match the schema). Messages never carry the key, the request or the provider's own text.
- Doctor. It checks only that the key is set, with no network call, and says how to fix a missing one.

## Numbers: `numbers.twilio`

The first `numbers` adapter (s1-numbers-twilio). It wraps the official `twilio` Node SDK in one file, `apps/receptionist/src/adapters/numbers/twilio/client.ts`, behind Cardea's `NumbersAdapter` contract. Nothing is arranged beforehand (D45): the setup wizard asks for everything.

- **Account step.** Asks for the Account SID and Auth Token, both prompted without echo and kept as secrets of this receptionist only (`ACCOUNT_SID`, `AUTH_TOKEN`). The help line prints where to sign up when there is no account yet and where the credentials are shown. `connect` fetches the account and reports whether it is on trial.
- **What a trial limits.** A trial account calls only verified numbers, callers first hear a trial notice, and it may own a single number. The wizard warns and offers to use an existing number or to skip the phone path; upgrading the account removes the limits.
- **Number step.** `search_and_buy`, `use_existing` or `skip`, with a country and an optional area code. A search returns at most 10 local numbers with voice; the monthly price is shown when Twilio's pricing resource reports one, otherwise the price is shown by the carrier at purchase. A purchase spends money, so `buy` refuses, before any call to Twilio, unless the operator types the offer's number back exactly.
- **Bind.** Points the number's voice webhook (POST) and status callback at Cardea's public address; binding the same addresses again changes nothing.
- **Errors.** Every Twilio failure becomes a `NumbersError` of kind `auth`, `not_found`, `quota` or `unavailable` with a message Cardea writes itself; the carrier's message, which can echo the account SID, is never copied, and no credential reaches a message or a log line.
- **Doctor.** Offline: it reports missing credentials as a failure naming the wizard step that sets them, and makes no network call.
- **Contract suite.** `apps/receptionist/test/conformance/numbers.suite.ts` runs against this adapter (over a fake HTTP client) and an in-memory fake; later carriers run it unchanged (D24, D25).
