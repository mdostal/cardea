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

## LLM adapters

Four `llm` adapters ship in the application, all through the Vercel AI SDK behind the engine's `LlmAdapter` (D29, D33): `llm.openai`, `llm.anthropic`, `llm.google` and `llm.openai-compatible` (a local model server or any endpoint that speaks the OpenAI chat completions API). `apps/receptionist/src/adapters/llm/ai-sdk.ts` is the only file that imports `ai` or an `@ai-sdk/*` package; a boundary test holds that.

- Setup. The wizard asks for the model (a short suggested list, default first, or "other" to type any name) and the API key, which is stored in the receptionist's secrets and never in settings. The compatible adapter first asks for the endpoint address: `https`, or plain `http` only on a loopback host (`localhost`, `127.0.0.1`, `::1`), with no user name or password in it. Its key is optional.
- Structured output, no tools. Every call asks for the engine's decision schema as a JSON-schema response format; no provider is offered a tool or a tool choice (D38). The answer is parsed against the schema before it is returned.
- What the model sees. The fixed rules are the system message and nothing else is. What the other party said, memory, tool results and notices go into user messages as labelled, JSON-encoded data blocks.
- Failures. Every failure is an `LlmError`: `auth` (no key, 401 or 403), `rate_limit` (429), `unavailable` (5xx or no connection), `timeout` (no answer in time, or the call was cancelled) and `invalid_output` (an answer that does not match the schema). Messages never carry the key, the request or the provider's own text.
- Doctor. It checks only that the key is set, with no network call, and says how to fix a missing one.
