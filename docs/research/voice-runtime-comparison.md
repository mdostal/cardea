# Voice runtime comparison

Status: research, 2026-12-12. Input to decisions D31 and D34 in `docs/deep-dive/02-decisions-and-open-questions.md`.

Method. Repository facts (licence, stars, last push, releases) were read from the GitHub API and the npm registry on 2026-12-12. Vendor documentation and pricing pages were fetched on 2026-12-12 unless a row says otherwise. The fetch tool returns a summary of each page, not the raw page, so quoted terms are paraphrases and the source URL is listed in section 9. Prices change; every price below is "as found on 2026-12-12" unless marked. Estimates are marked as estimates. Things that could not be confirmed are collected in section 8.

## 1. Summary and recommendation

Cardea needs a "voice runtime" adapter: something that holds the audio connection to a caller or meeting, understands speech, speaks, and calls Cardea's conversation engine once per turn. Seven families of option were studied: LiveKit Agents (TypeScript), Pipecat (Python), OpenAI's realtime stack, carrier-run speech (Twilio ConversationRelay and its Telnyx equivalent), hosted voice platforms, a home-built TypeScript runtime, and a few smaller options (Cloudflare Agents voice, Vercel AI SDK realtime, Gemini Live).

Recommendation, which confirms D31 and D34 with one addition:

1. **LiveKit Agents (TypeScript) is the first runtime.** It is Apache-2.0, written in TypeScript, active (agents-js 1.12.0 published 2026-12-10), and it covers phone (through its SIP service), transfer, and meeting-style rooms in one design. The earlier note that warm transfer is Python-only is out of date: `WarmTransferTask` exists in the Node package (section 3.1).
2. **Pipecat is the second runtime**, as planned. It has the widest provider list (49 speech-to-text, 69 text-to-speech, 36 LLM services in its catalogue on 2026-12-12), runs local models, takes carrier audio over plain WebSockets (no UDP port range, no SIP server), and has an open turn-detection model. Its cost is a Python process beside the Node one.
3. **Add a carrier-run speech adapter (Twilio ConversationRelay, then Telnyx) as a cheap third runtime.** The carrier does speech-to-text and text-to-speech and sends Cardea text turns over a WebSocket. That maps one-to-one onto the engine's "turn in, text out" contract, needs no media code, and works behind any NAT. It costs more per minute ($0.07 on Twilio) and gives the operator the least control, but it is the fastest route to a first live call and a useful A/B baseline.
4. **OpenAI Realtime/GPT-Live over SIP is a later, optional speech-to-speech runtime.** Hosted platforms (Vapi, Retell, ElevenLabs, Deepgram) come last, if at all. A home-built runtime is not justified now; section 3.6 lists what it would take.

The new facts that matter most: the LiveKit turn-detector model is licensed for use only inside LiveKit Agents; LiveKit's Twilio WebSocket "Connectors" work only on LiveKit Cloud, so a self-hosted LiveKit phone path means SIP trunks, a public IP and a UDP port range; and the Vercel AI SDK now has an experimental realtime API but no telephony, so it is a toolbox for a home-built runtime rather than a runtime.

What would change the order is in section 5.

## 2. What Cardea needs from a voice runtime

A voice runtime is one implementation of one Cardea adapter. The adapter contract, in plain words:

- **Start a session for a receptionist.** Cardea hands the runtime a receptionist identity, a greeting, the configured speech-to-text, text-to-speech and language settings, the recording setting for this call, and the caller identity if known. The runtime returns a session handle.
- **Receive caller audio.** The runtime owns the audio path: carrier or meeting audio in, decoding, resampling, voice activity detection, and speech-to-text. Cardea never touches raw audio unless recording is on.
- **Call the engine once per turn.** When the runtime decides the caller has finished a turn, it sends the transcript (and, where available, partial transcripts and the confidence) to the Cardea conversation engine. The engine returns the reply text, or a stream of reply text, plus any actions (transfer, take message, hang up, change recording). The engine is the brain; the runtime must not call its own LLM for receptionist logic. For speech-to-speech runtimes, where the model itself reasons, the engine is reached through tool calls and a policy prompt, and the adapter declares that it is "engine-assisted" rather than "engine-driven" (see 3.3).
- **Speak.** Stream reply text to text-to-speech and play it. Support "speak now" for system prompts (hold notices, recording notices).
- **Interrupt.** If the caller talks over the receptionist, stop speaking quickly and tell the engine how much of the reply the caller actually heard. Twilio's interrupt message carries exactly this (`utteranceUntilInterrupt`); other runtimes expose similar events.
- **Transfer.** Cold transfer (hand the call to the operator's number and leave) and warm transfer (call the operator, brief them, then connect). The adapter reports success, no answer, or declined, so the engine can fall back to taking a message.
- **Hang up.** End the call on engine request or on caller hang-up, and report why it ended.
- **Record on or off.** A per-call switch, changeable mid-call, with an audit event (D26). The runtime must either record itself or hand audio to a Cardea recorder.
- **Events and metrics.** A uniform event stream: call started, speech started and ended, turn sent to engine, first audio out, interruption, transfer progress, call ended. Metrics per turn: end-of-speech to first-audio-out latency, speech-to-text latency, engine latency, text-to-speech latency, interruption stop time. These are what make A/B testing (section 6) possible.
- **Capabilities declaration.** Each runtime states what it supports (warm transfer, local models, recording, meeting join, engine-driven turns), so the wizard can hide options that do not work.

A sketch of the interface, as a guide to the shape and not final code:

```ts
interface VoiceRuntime {
  readonly id: string;                          // "livekit" | "pipecat" | "carrier-relay" | ...
  readonly capabilities: RuntimeCapabilities;
  start(session: SessionSpec, engine: TurnEngine): Promise<RuntimeSession>;
}
interface RuntimeSession {
  speak(text: AsyncIterable<string> | string, opts?: { interruptible?: boolean }): Promise<void>;
  interrupt(): Promise<{ spokenText: string }>;
  transfer(target: string, mode: "cold" | "warm", briefing?: string): Promise<TransferResult>;
  setRecording(on: boolean, reason: string): Promise<void>;
  hangUp(reason: string): Promise<void>;
  events: AsyncIterable<RuntimeEvent>;          // uniform event and metric stream
}
interface TurnEngine {
  onTurn(turn: { transcript: string; final: boolean; heardSoFar?: string }): AsyncIterable<EngineAction>;
}
```

## 3. The options

Each subsection gives what the option is, who owns what, a facts table, strengths, weaknesses, risks, fit as a Cardea adapter, and cost. Scores are in section 4.

### 3.1 LiveKit Agents (TypeScript)

**What it is.** LiveKit is a WebRTC platform: a media server (`livekit-server`, Go), a SIP gateway (`livekit/sip`, Go), a recording service (`livekit/egress`, Go), and an agents framework in Python and TypeScript. The agent is a worker process that registers with the server and is dispatched into a room when a call arrives. A phone call becomes a SIP participant in a room; the agent is another participant in the same room.

**What it owns.** SIP termination and dispatch rules, media routing, voice activity detection, turn detection, the speech-to-text, LLM and text-to-speech pipeline and its plugin interfaces, interruption handling, cold transfer (SIP REFER), a prebuilt warm-transfer task, a native MCP client, and a test and simulation framework.

**What Cardea owns.** Receptionist registry, screening rules and the engine, number purchase and binding through the carrier's API (LiveKit sells numbers only on its cloud), the recording switch, the operator API and MCP server, and the mapping from Cardea provider settings to LiveKit plugins and trunks. The engine plugs in as the LLM stage of the pipeline (a custom LLM node that calls `onTurn`).

| Fact | Value (as found 2026-12-12) |
|---|---|
| Licence | Apache-2.0 for agents-js, agents (Python), server, SIP, egress. Turn-detector models: "LiveKit Model License" (see below) |
| Language | TypeScript, Node >= 22. The Node package depends on the native `@livekit/rtc-node` (1.2.4, Apache-2.0) |
| Version and activity | `@livekit/agents` 1.12.0 published 2026-12-10; agents-js 985 stars, pushed 2026-12-12; Python agents 15.6k stars; server 22.7k stars, v1.14.0 on 2026-12-10; SIP v1.28.0 tag; egress v1.15.0 tag |
| Self-host footprint | `livekit-server` (ports 7880, 7881 TCP, UDP 50000-60000; TURN 5349 or 443 optional), `livekit-sip` (5060, UDP 10000-20000, public IP), Redis, the agent worker, optionally egress. The SIP service README says it talks to the server over Redis. Docs recommend Docker host networking. About four processes plus Redis |
| Phone carriers | Any SIP trunk. LiveKit documents Twilio, Telnyx, Plivo and others as tested. Twilio WebSocket "Connectors" and WhatsApp calling exist but are LiveKit Cloud only |
| Transfer | Cold: `TransferSIPParticipant` (REFER). Warm: `WarmTransferTask` in the Node package (`workflows` namespace, since v1.5 per docs; source in `agents/src/beta/workflows/warm_transfer.ts`, a Node example `examples/src/warm_transfer.ts`, and several closed Node bug reports). One docs page still says Python only; the code and the task page disagree with it |
| Recording | Egress service (needs the same Redis, 4 CPU and 4 GB per instance advised; room composite uses 2 to 6 CPU; audio-only footprint not documented) or a tap in the agent process. Cloud: audio-only transcode $0.005 per minute on Ship |
| Turn detection | Silero VAD, STT endpointing, or a turn-detector model. `v1-mini` (multilingual, 14 languages) runs on CPU, about 310 to 340 MB per loaded copy, works in Node (`@livekit/agents` 1.10.0 and later), free in any context. `v1` (full) is served by LiveKit Inference only; self-hosted use beyond a development allowance costs $0.50 per 1,000 requests (Ship and Scale). Adaptive Interruption: $1.20 per 1,000 requests self-hosted past the allowance. Text detector (Qwen2.5-0.5B, 396 MB) is deprecated. npm `@livekit/local-inference` 0.3.2 is the on-device engine |
| Provider plugins (Node) | Speech-to-text in Node: AssemblyAI, Deepgram, ElevenLabs, Gemini, Inworld, Meta, Mistral, OpenAI, OVHCloud, Sarvam, Soniox, xAI (docs page). Text-to-speech plugins in the repo include Cartesia, ElevenLabs, Deepgram, OpenAI, Google, Rime, Hume, Inworld, Speechify, Fish Audio. LLM: OpenAI (and any OpenAI-compatible endpoint), Anthropic, Google, Mistral, xAI, Cerebras and others. Realtime models: OpenAI (Realtime, GPT-Live), Google, xAI, Phonic. Azure, Google Cloud STT, Cartesia STT, Speechmatics and Groq STT are Python only |
| Local models | No Whisper, Kokoro or Piper plugin in the Node package. Local speech goes through an OpenAI-compatible server (for example a self-hosted Whisper or Kokoro server) via the OpenAI plugin's base URL, or a custom plugin (the STT and TTS base classes are public) |
| Meetings reuse | Strong. Phone dial-in: outbound SIP participant into the meeting number plus DTMF. Browser bot or hosted bot: audio is bridged into a room as a participant (bridge code needed) |
| Cloud (optional) | Build $0 per month: 1,000 agent minutes, 5 concurrent sessions, 1,000 third-party SIP minutes, one free US local number, $2.50 inference credit. Ship from $50: 5,000 minutes, 20 concurrent, then $0.01 per minute and $0.004 per SIP minute. Scale from $500. LiveKit's own calculator example totals $0.0479 per minute (agent $0.01, telephony $0.01, observability $0.01, LLM $0.0014, STT $0.0075, TTS $0.009) |

**The turn-detector licence.** The model files on Hugging Face are under the LiveKit Model License. As read on 2026-12-12 it grants a royalty-free right to use, copy and distribute, but says the models may not be used "on a standalone basis or with any other frameworks", forbids using them or their outputs to train other models, and applies the same terms to derivatives. For a LiveKit runtime that is fine. It means the same model cannot be reused in the Pipecat or home-built runtime, and Cardea's MIT repository must not vendor the weights; it should download them on first run, as LiveKit's own tooling does. That is an obligation to confirm with the licence text before the first release (section 8).

**Strengths.**
- TypeScript end to end; the engine and the runtime can share one language and one process boundary.
- One SIP layer serves every carrier, so "three phone providers" (D24) become three trunk configurations plus carrier REST for numbers.
- Warm transfer, cold transfer, MCP tools and tests are built in.
- Healthy project: weekly releases, large user base, vendor funded.
- Rooms are a natural meeting bridge.

**Weaknesses.**
- Heaviest self-host of the options: server, SIP, Redis, worker, plus public IP and a wide UDP range. "One container" is possible by running a process supervisor inside it, but it is one container with five processes and host networking, which is not a typical single-container deployment.
- The Node plugin set is smaller than the Python one (several speech-to-text vendors are Python only), and there is no local speech plugin.
- Best turn-detection and interruption models are metered when self-hosted, or licence-bound to LiveKit.
- The company's commercial direction is its cloud; Connectors are cloud only.

**Risks.** The Node SDK trails Python and has had bugs in the warm transfer task (several closed issues in the repository). Licence terms on models could tighten. Plugin churn between 1.x minor versions.

**Fit as a Cardea adapter.** Medium-thin. Cardea writes a launcher for server, SIP and worker, a custom LLM node that calls the engine, trunk and number management, and an event mapper. Engine-driven turns work because the LLM stage is replaceable. Roughly the largest of the first two adapters in setup, the smallest in language mismatch.

**Cost.** Self-hosted: no platform fee; per-minute cost is telephony plus provider calls (section 4.3). Cloud: see table.

### 3.2 Pipecat (Python sidecar)

**What it is.** A Python framework for voice and multimodal agents, backed by Daily. A pipeline of frame processors: transport in, voice activity detection, speech-to-text, context aggregation, LLM, text-to-speech, transport out.

**What it owns.** The media pipeline, voice activity detection, turn detection, service integrations, telephony serializers, interruption, flows, and transports. **What Cardea owns.** The control plane in Node (API, MCP, wizard, policy, memory, engine), a thin Python worker that hosts the pipeline, the connection between them, and carrier REST calls for numbers, recording and transfer. The engine plugs in as a custom LLM service that forwards the context to Cardea over a local WebSocket or HTTP call and streams text back.

| Fact | Value (as found 2026-12-12) |
|---|---|
| Licence | BSD-2-Clause (compatible with MIT) |
| Language | Python 3.11 to 3.14 server side. JavaScript, React and other SDKs are clients only; no Pipecat-maintained Node server was found |
| Version and activity | v1.18.0 on 2026-12-05; releases on 2026-10-19, 10-24, 10-29, 11-12, 11-22, 12-05; 17.8k stars, pushed 2026-12-12 |
| Self-host footprint | One Python process (plus the Node control plane). Carrier audio arrives over a WebSocket, so there is no SIP server, no Redis and no UDP range. The core wheel is 13 MB; local models and onnxruntime add to the image (image size not measured, section 8) |
| Phone carriers | WebSocket transports with serializers for Twilio, Telnyx, Plivo and Exotel (transports docs). Also a SIP transport (listed earlier from the repository; the transports page does not mention SIP) |
| Transfer | Warm transfer example in the repository (flows). Cold transfer through carrier REST (Twilio, Telnyx) written by Cardea |
| Recording | Audio buffer processors in the pipeline, or carrier recording through REST |
| Turn detection | Silero VAD plus Smart Turn v3, an open model (BSD-2, 1.7k stars, last push 2026-11-09) that runs on CPU through onnxruntime. A commercial option (Krisp) also exists |
| Provider plugins | Catalogue count on 2026-12-12: 49 speech-to-text, 36 LLM, 69 text-to-speech, 16 speech-to-speech (OpenAI Realtime and GPT-Live, Gemini Live, Nova Sonic, Grok, Ultravox, Azure Voice Live and others). Includes community entries |
| Local models | Whisper, Kokoro, Piper (as extras) and Ollama are maintained by Pipecat. Others in the repository: moonshine, funasr, xtts, pocket-tts |
| Meetings reuse | Strong for audio bridging: a WebSocket transport fits the audio streams of hosted bots and the self-hosted Attendee bot; Daily and LiveKit transports join rooms; a speaking meeting bot from MeetingBaaS is built on Pipecat (earlier notes) |

**Strengths.** Widest provider list, including local models. The turn model is open and usable outside any one framework. No UDP exposure. Mature (v1.x, regular releases). Flows, the structured-conversation helper, is now built in (the standalone flows repository was archived in 2026-07).

**Weaknesses.** Two languages and two runtimes in one image, two dependency trees to patch, and a Python worker to supervise. The TypeScript preference in D34 is not met on the server side. The pipeline is Python objects; Cardea's adapter settings must be translated into Python service classes.

**Risks.** Fast release cadence means API movement between minor versions. The Python and Node halves can drift. Image size grows quickly with local models.

**Fit as a Cardea adapter.** Medium. A thin Python worker (roughly one file per carrier serializer choice) plus a Node supervisor and a message protocol. Effort is dominated by the cross-process contract, not by voice logic.

**Cost.** No platform fee for self-hosting. Daily's hosted Pipecat Cloud exists but was not priced here.

### 3.3 OpenAI Agents SDK realtime and Realtime/GPT-Live over SIP

**What it is.** OpenAI's speech-to-speech models take audio in and produce audio out in one model. Two TypeScript routes exist. (a) The Agents SDK for TypeScript (`@openai/agents`, MIT, 0.23.2 on 2026-12-09, 4.1k stars, pushed 2026-12-12) has realtime agents with WebRTC, WebSocket and SIP transports, and extension transports for Twilio and Cloudflare. (b) The SIP service takes calls from any SIP trunk straight into OpenAI (`sip.api.openai.com`, TLS on 5061, SRTP over UDP from published address ranges), sends a webhook to Cardea, which accepts, rejects, refers (cold transfer) or hangs up through REST, and attaches a sideband WebSocket for events and tool calls.

**What it owns.** Everything in the audio path: speech recognition, reasoning, speech generation, voice activity detection, interruption. **What Cardea owns.** The webhook service, the instructions, the tool definitions, transfer and recording logic, and the engine as a set of tools.

| Fact | Value (as found 2026-12-12) |
|---|---|
| Licence | SDK MIT. Models and service are closed and metered |
| Language | TypeScript (also Python). The `openai` package supports the SIP webhook flow |
| Version and activity | `@openai/agents` 0.23.2; pre-1.0 |
| Self-host footprint | A small HTTPS and WebSocket service; no media server, no UDP ports of ours. Needs a public HTTPS endpoint for webhooks. The audio path is cloud only |
| Phone carriers | Any SIP trunk pointed at OpenAI. Outbound (GPT-Live only) needs TLS signalling and SDES-SRTP and an E.164 destination. Limits on the page: 3 minutes ringing, 2 hours connected |
| Transfer | Cold only through the REFER endpoint. Warm transfer would need Cardea to place a second call and bridge, which the SIP flow does not provide |
| Recording | Not covered in the SIP documentation. Cardea would have to capture audio events from the sideband socket or record at the carrier |
| Turn detection | Inside the model service (server voice activity detection) |
| Provider plugins | OpenAI only. (Pipecat and LiveKit can drive the same models, and can also drive Gemini Live; that is a speech-to-speech option inside those runtimes) |
| Local models | None |
| Meetings reuse | Outbound GPT-Live SIP to a meeting's dial-in number; a browser bot can feed the WebSocket or WebRTC transports |

Price: GPT-Live $0.05 per minute active and $0.02 per minute standby, billed per second. `gpt-realtime-2.1` audio is $32 per million input tokens and $64 per million output tokens; `gpt-realtime-2.1-mini` is $10 and $20. The pricing page gives no per-minute estimate for the token-priced models. Whether GPT-Live includes its reasoning model or bills it separately was not confirmed (a third-party page says "plus the backend LLM cost").

**Strengths.** Lowest latency path, least code, no media server, natural-sounding interruption. The thinnest adapter after carrier-run speech.

**Weaknesses.** One vendor. The brain is the model, so the Cardea engine is advisory (through tools and instructions) rather than in control of each turn, which conflicts with the engine-per-turn design for screening. No separate speech-to-text, text-to-speech or LLM adapters, which conflicts with D24 (three providers each). No local operation. Recording and warm transfer are Cardea's work.

**Risks.** Fast-moving product names (Realtime, GPT-Live, several model versions in one month). Sensitive call audio goes to one vendor.

**Fit as a Cardea adapter.** Thin, but engine-assisted rather than engine-driven. Suitable as an optional runtime, not as the default.

### 3.4 Carrier-run speech (Twilio ConversationRelay and Telnyx equivalent)

**What it is.** The carrier answers the call and does speech-to-text and text-to-speech itself. Cardea runs a WebSocket server and receives caller speech as text, then sends reply text, which the carrier speaks. Twilio's TwiML `<Connect><ConversationRelay>` does this; Telnyx offers "Conversation Relay" with the same message shape.

**What it owns.** Telephony, speech recognition, speech synthesis, voice activity detection, interruption detection, DTMF detection. **What Cardea owns.** The WebSocket server, the engine (one-to-one with the protocol), and carrier REST calls for numbers, recording and transfer.

| Fact | Twilio ConversationRelay | Telnyx Conversation Relay |
|---|---|---|
| Licence | Closed service; `twilio-node` MIT | Closed service; `telnyx-node` MIT (earlier notes) |
| Protocol | WebSocket. In: `setup`, `prompt` (voicePrompt, lang, last), `dtmf`, `interrupt`, `error`. Out: `text` (token, last, interruptible), `play`, `sendDigits`, `language`, `config`, `end` | `prompt` with voicePrompt, lang, last in; `text` with token and last out. Whether it is wire compatible with Twilio is not stated |
| Speech providers | STT: Deepgram, Google. TTS: Google, Amazon Polly, ElevenLabs, Deepgram (Twilio page) | STT: Deepgram, Google, Telnyx. TTS: Telnyx voice catalogue |
| Interruption | Yes; reports `utteranceUntilInterrupt` and `durationUntilInterruptMs`, so the engine knows what was heard | Handled in call control; detail not on the page |
| Transfer | `end` with `handoffData` returns control to the TwiML action URL, where Cardea returns `<Dial>` for a cold transfer, or a conference for a warm one (Cardea writes the briefing leg) | Not on the page; Telnyx call control has transfer ($0.10 per use, earlier notes) |
| Recording | Carrier recording through REST: $0.0025 per minute plus $0.0005 storage per minute per month | Carrier recording $0.002 per minute (earlier notes) |
| Self-host | Cardea's WebSocket server is self-hosted; the speech and telephony are cloud | Same |
| Price | $0.07 per minute for ConversationRelay, plus $0.0085 per minute US local inbound and $1.15 per month per number (pricing page, "current as of October 2026") | From $0.05 per minute (product page); inbound telephony extra |
| Meetings reuse | Outbound call to a dial-in number, `sendDigits` for the meeting ID and passcode | Same shape; DTMF not confirmed |

**Strengths.** The simplest adapter: no audio code, no UDP, one WebSocket endpoint, runs in a single container behind any HTTPS proxy. The engine runs every turn. Carrier compliance and number handling come with it. Excellent as a baseline in A/B tests because the carrier's speech stack is a fixed reference.

**Weaknesses.** Only two carriers offer it (as found); there is no third. Speech vendors are limited to the carrier's list, there are no local models, and the turn-detection logic is the carrier's. Twilio's documentation notes turn detection is not available for PCI or HIPAA use (earlier notes). Highest price per minute of the self-run options.

**Risks.** Protocol is carrier-specific (an adapter per carrier). Pricing and provider lists change at the carrier's discretion. Does not satisfy "three providers" for speech-to-text and text-to-speech by itself.

**Fit as a Cardea adapter.** Thinnest. A few hundred lines of WebSocket handling, a TwiML or call-control webhook, and REST calls. It is a good first adapter to prove the contract.

### 3.5 Hosted voice platforms (Vapi, Retell, Bland, ElevenLabs Agents, Deepgram Voice Agent, Ultravox)

**What they are.** Cloud services that run telephony, speech, the LLM and the turn logic, and expose configuration, webhooks and tool calls. Most can call a customer-hosted LLM endpoint for the "brain".

| Platform | Licence and hosting | What the page showed (2026-12-12) | Brain on our side | Phone |
|---|---|---|---|---|
| Vapi | Closed, cloud only | $0.05 per minute hosting; estimated total $0.082 to $0.129 per minute with Deepgram, an OpenAI model and ElevenLabs; Core $29 per month; Pro $999 per month minimum | Custom LLM supported (earlier notes) | Vapi SIP free; Twilio $0.008 inbound; Telnyx $0.0055 |
| Retell | Closed, cloud only | $0.055 per minute infrastructure; LLM from $0.0016 per minute; voices $0.015 (ElevenLabs from $0.040); numbers $2 per month; AI fee stops after a transfer | Custom LLM (earlier notes) | Twilio $0.015 per minute; SIP free |
| Bland | Closed | Earlier notes (2026-12-11): $0.12 to $0.14 per minute plus plan; not re-fetched | Not confirmed | Separate |
| ElevenLabs Speech Engine | Closed; JS and Python SDKs | ElevenLabs does speech-to-text and text-to-speech and our server sends reply text over a WebSocket (ElevenLabs connects to us); $0.08 per minute; conversations up to 2 hours; changelog entry 2026-05-25 | Yes, that is the product | Telephony, transfer and recording not on the page; a Twilio custom-LLM guide exists |
| ElevenLabs Agents (full) | Closed | $0.08 per minute speech engine plus LLM | Optional | Twilio and SIP |
| Deepgram Voice Agent | Closed; self-host only on enterprise contracts (earlier notes) | $0.075 per minute standard; $0.065 with your own LLM; $0.050 with your own LLM and TTS (pay as you go); billed on connection time | Yes (BYO LLM) | Telephony guide exists |
| Ultravox | Weights MIT (v0.6, 2025-08); hosted API closed | $0.05 per minute after 30 free minutes; Pro $100 per month; 5 concurrent on pay as you go; SIP 0.5 cent per minute | Its own speech-to-speech model | SIP |

**Verdict.** Useful as one optional adapter family ("hosted engine") for operators who accept cloud dependence. They fail D29's reuse goals in three ways: they own the three provider slots (D24), they cannot be self-hosted (D9), and they put transfer and recording behind their own APIs. Per-minute markup of $0.05 or more cancels the "cheap self-host" point. The Speech Engine and Deepgram BYO-LLM variants are the closest to Cardea's engine-per-turn contract and would be the first to adapt.

**Fit as a Cardea adapter.** Thin per vendor (webhook plus tools), but each vendor is a different adapter, so the total is large for the benefit.

### 3.6 A home-built TypeScript runtime

**What it would be.** A Node service that accepts a carrier media WebSocket (Twilio Media Streams, Telnyx streaming, Plivo, Vonage), runs streaming speech-to-text, calls the engine, streams text-to-speech back, and handles voice activity, turn-taking and barge-in. The Vercel AI SDK (7.1.5, Apache-2.0) already provides stable `generateSpeech` and `transcribe` calls across many vendors, an experimental `streamSpeech`, and an experimental realtime API (OpenAI, Google, xAI) with server WebSocket helpers, which covers the model-adapter layer and part of the speech layer. It has no telephony. Local speech in Node would come from sherpa-onnx (Apache-2.0, Node addon, earlier notes) and `onnxruntime-node`.

**Components and honest sizing (estimates, relative sizes).**

| Component | Size | Notes |
|---|---|---|
| Carrier media adapters (3) | S to M each | mu-law 8 kHz framing, resampling to 16 kHz, `clear` and `mark` messages, DTMF, start and stop events; each carrier differs in small ways |
| Streaming speech-to-text adapters (3) | S each | WebSocket clients, partial and final results, reconnect |
| Streaming text-to-speech adapters (3) | S to M each | Chunked text in, audio out, cancel on interrupt, sentence chunking |
| Voice activity detection | S | Silero through onnxruntime |
| Turn detection | M | Silence thresholds are easy; "has the caller finished?" is hard. The Smart Turn v3 model is BSD-2 and could be run in Node through onnxruntime (not tested); the LiveKit model cannot be used (licence) |
| Barge-in and echo | M to L | Stop playback fast, discard queued audio, tell the engine what was heard, avoid the receptionist hearing itself on speakerphone or poor lines |
| Jitter, silence, timeouts, reconnects | M | Carrier packet gaps, long silences, dropped sockets |
| Transfer and recording per carrier | M | Same as in every other option |
| Metrics and tracing | S | Needed for A/B anyway |
| Tests with recorded audio | M | A replay harness is needed regardless (section 6) |

Estimate: a first call that works in quiet conditions is a few weeks for one engineer; a runtime that behaves well on noisy phone lines with interruptions is on the order of two to four engineer-months, with a continuing tail for each new carrier and speech vendor. These are estimates, not measurements.

**The known hard parts.** Turn detection quality (the main source of "talks over me" and "long pauses"), echo and barge-in on phone audio, latency budget (carrier to speech-to-text to engine to text-to-speech to carrier must fit roughly 1 second to feel natural; this is a widely used rule of thumb, not measured here), and keeping up with provider API changes.

**Fit.** Maximum control and the smallest footprint (one Node process, no UDP). It is only worth building if both LiveKit and Pipecat fail the self-host or quality tests. The carrier-run adapter (3.4) is effectively the first slice of this runtime for the text-turn path, which is why it is recommended early.

### 3.7 Other options found

| Option | What it is | Verdict |
|---|---|---|
| Vercel AI SDK realtime and speech | `ai` 7.1.5, Apache-2.0. Stable `generateSpeech` and `transcribe` (18 transcription providers listed); experimental `experimental_streamSpeech` and `experimental_realtime` (OpenAI, Google `gemini-3.1-flash-live-preview`, xAI, Mistral, AI Gateway). Tool calls are executed client-side. No telephony or transfer | Building block for the model, speech and realtime adapters (consistent with D33). Not a runtime |
| Cloudflare Agents voice | `agents` 0.36.0, MIT, voice in beta since 0.23.0. `withVoice` mixin, Workers AI speech-to-text (Flux, Nova-3) and text-to-speech, Deepgram, ElevenLabs and Telnyx providers, Twilio and Plivo audio WebSocket adapters | Runs on Workers and Durable Objects only; not a one-container self-host. Worth watching, not an adapter now |
| Gemini Live | WebSocket, 16 kHz PCM in, 24 kHz out, barge-in, tools, 70 languages; `gemini-3.1-flash-live-preview` priced at $3.00 per million audio input tokens ($0.005 per minute) and $12.00 per million audio output tokens ($0.018 per minute); preview status. Partners: LiveKit, Pipecat, Voximplant (telephony) | Reach it through LiveKit or Pipecat as a speech-to-speech provider, not as its own runtime. Google has no phone product in the docs read |
| Dograh | BSD-2, Python, Pipecat-based, 6.4k stars, pushed 2026-12-12; workflow builder, many carriers, MCP | A platform, not a library; study for carrier abstraction (earlier notes) |
| Linedesk | MIT, TypeScript, on LiveKit Agents, 34 stars, pushed 2026-12-11 | The closest existing receptionist; study, do not depend on |
| Small TypeScript libraries (Patter, Bodhi, Micdrop, Dialtone) | Seen in searches in earlier notes; health unverified | Not credible enough to build on |
| Vocode, TEN framework, FastRTC, Bolna | Stale (Vocode), non-open licence (TEN), demo grade (FastRTC), Twilio-centric server (Bolna) | Rejected in earlier notes; not re-checked |

## 4. Cost-benefit analysis

### 4.1 Criteria and weights

| Criterion | Weight | Why this weight |
|---|---|---|
| TypeScript first | 12 | D34 prefers TypeScript throughout; it lowers maintenance cost but is a preference, not a blocker |
| Single-container self-host ease | 14 | D9 and D24: Cardea must be easy to pull down and run as one container |
| Provider breadth, including bring-your-own and local models | 16 | D16 to D19 and D24: three providers per capability, local operation, operators choose |
| Transfer and recording | 12 | Forwarding is the product (D21, D35) and recording is a per-call setting (D26) |
| Meetings reuse | 10 | Meetings are the second top capability (D35) but follow the phone epic |
| Project health and licence | 10 | An MIT project can depend only on compatible licences, and on projects that will still exist in a year |
| Effort to adapt | 14 | How thin the adapter is, and whether the engine can drive every turn |
| Running cost per minute at low volume | 12 | The selling point is cheap self-hosting |

Weights sum to 100. Scores run from 1 (poor) to 5 (strong). These are judgements from the facts in section 3, not measurements, and they do not capture conversation quality, which only the A/B tests in section 6 can show.

### 4.2 Scored matrix

| Criterion (weight) | LiveKit Agents JS | Pipecat | OpenAI realtime / SIP | Carrier-run speech | Hosted platforms | Home-built TS |
|---|---|---|---|---|---|---|
| TypeScript first (12) | 5 | 1 | 5 | 5 | 3 | 5 |
| Single-container self-host (14) | 3 | 4 | 5 | 5 | 2 | 5 |
| Provider breadth and local (16) | 4 | 5 | 1 | 2 | 2 | 3 |
| Transfer and recording (12) | 4 | 4 | 3 | 4 | 4 | 3 |
| Meetings reuse (10) | 5 | 4 | 3 | 3 | 2 | 3 |
| Health and licence (10) | 4 | 5 | 4 | 3 | 3 | 2 |
| Effort to adapt (14) | 3 | 3 | 3 | 5 | 3 | 1 |
| Cost per minute, low volume (12) | 4 | 4 | 3 | 2 | 2 | 5 |
| **Weighted score (of 5)** | **3.94** | **3.76** | **3.30** | **3.64** | **2.60** | **3.38** |

Reading the matrix. LiveKit leads because it is the only option that is both TypeScript and strong on meetings and transfer. Pipecat is close and wins on breadth and project health. Carrier-run speech scores well because it is the thinnest adapter, but it cannot be the only runtime because of its provider limits and price. The home-built score is inflated by cost and language; it carries the largest build risk, which the matrix does not show. The weighted differences between the top three are small (0.3 points), so the ordering rests on the effort and risk analysis below as much as on the number.

### 4.3 Running cost per call-minute

Prices as found on 2026-12-12 unless marked. Inbound US local calls. The text-to-speech figure uses an estimate of spoken characters: about 15 characters per second of speech, with the receptionist speaking about 40 percent of a call, so 15 x 60 x 0.4 = 360 characters per call-minute (estimate).

**Stack 1: self-hosted LiveKit or Pipecat, cloud speech and LLM, SIP trunk at Telnyx.**

| Item | Per call-minute | Basis |
|---|---|---|
| SIP trunk inbound | $0.0032 | Earlier notes (2026-12-11), not re-fetched |
| Speech-to-text, Deepgram Nova-3 streaming | $0.0048 | Deepgram pricing page, pay as you go |
| LLM | $0.0010 to $0.0030 | LiveKit's per-minute examples: Gemini 3.1 Flash Lite $0.0010, GPT-5.4 mini $0.0030 |
| Text-to-speech, Deepgram Aura-2 | $0.0108 | $0.030 per 1,000 characters x 0.360 thousand characters (estimate) |
| **Total** | **$0.0198 to $0.0218** | 0.0032 + 0.0048 + 0.0010 + 0.0108 = 0.0198; with the $0.0030 model, 0.0218 |

Add recording when on: carrier recording at $0.002 to $0.0025 per minute, or storage cost for a self-recorded file.

**Stack 2: Twilio ConversationRelay with Cardea's own LLM.**

| Item | Per call-minute | Basis |
|---|---|---|
| ConversationRelay (carrier speech) | $0.0700 | Twilio pricing page |
| Inbound local voice | $0.0085 | Twilio pricing page |
| LLM | $0.0010 to $0.0030 | As above |
| **Total** | **$0.0795 to $0.0815** | 0.0700 + 0.0085 + 0.0010 = 0.0795 |

Telnyx variant (estimate): $0.05 + $0.0032 + $0.002 (third-party breakdown of inbound and call-control fees) + LLM $0.0010 to $0.0030 = $0.0562 to $0.0582.

**Stack 3: OpenAI GPT-Live over a Telnyx SIP trunk.** $0.05 (active) + $0.0032 (trunk) = $0.0532 per call-minute, before any separately billed reasoning model (unconfirmed) and before recording.

**Stack 4: hosted platform.** Vapi: $0.082 to $0.129 per minute from its page (0.0095 + 0.0077 + 0.0146 + 0.05 = 0.0818 at the low end; 0.0099 + 0.0452 + 0.0238 + 0.05 = 0.1289 at the high end) plus telephony; with Telnyx at $0.0055 the range is about $0.087 to $0.134. Retell low case: $0.055 + $0.0016 + $0.015 + $0.0032 (own trunk) = $0.0748.

**LiveKit Cloud** (instead of self-hosting the server): LiveKit's own calculator example is $0.0479 per minute at Build and Ship plan rates, with $0 plan fee for 1,000 agent minutes per month.

**At low volume.** Take 300 call-minutes per month (an assumption for a single operator). Stack 1 is about 300 x $0.0208 = $6.2 plus a $1 number, plus the server. Stack 2 is 300 x $0.0805 = $24.2 plus a $1.15 number. Vapi at the low case is about 300 x $0.087 = $26. The server for a self-hosted stack is an estimate of $5 to $20 per month for a small virtual machine (not researched), so at this volume the fixed costs, not the per-minute costs, decide, and the per-minute gap between self-run and carrier-run is about $18 per month. At 3,000 call-minutes the gap becomes about $180 per month, which is when stack 1 clearly pays.

### 4.4 Effort per adapter (relative sizes, not dates)

| Adapter | Relative size | Where the effort is |
|---|---|---|
| Carrier-run speech (Twilio) | S | WebSocket server, TwiML webhook, REST for numbers and recording, transfer through call control |
| OpenAI realtime / SIP | S to M | Webhook and sideband socket, tools that expose the engine, recording and warm transfer by hand |
| LiveKit Agents JS | M to L | Launcher for server, SIP, Redis and worker; custom LLM node; trunk and number management; recording tap or egress; event mapping; container networking |
| Pipecat sidecar | M to L | Python worker, cross-process protocol, translating Cardea provider settings into Pipecat services, image build with optional local models |
| Hosted platform (each) | S to M each | Webhook, tools, mapping of settings; each vendor differs |
| Home-built TS | XL | Section 3.6 |
| Meeting bridges (each) | M | Audio bridge to the runtime plus dial-in logic (section 4.5) |

### 4.5 Reusing runtimes for meetings

D33 sets the default: join a meeting by dialling in over the phone path, with a browser bot and a hosted bot service as further adapters. How each runtime fits:

| Route | LiveKit | Pipecat | OpenAI SIP | Carrier-run | Hosted platform |
|---|---|---|---|---|---|
| Dial-in (PSTN or SIP) | Outbound SIP participant to the meeting number, then DTMF for ID and passcode | Telephony transport outbound, DTMF through carrier API | Outbound GPT-Live SIP (TLS and SDES-SRTP trunk; E.164 only) | Outbound call with `sendDigits` for passcode | Outbound call; DTMF support not verified |
| Browser-join bot feeding audio to the runtime | Bot publishes and subscribes audio in a room; bridge code needed | WebSocket transport receives and sends audio; Attendee exposes audio over WebSockets (README) | WebSocket or WebRTC transport | Not applicable (needs a phone leg) | Not applicable |
| Hosted bot service with two-way audio (Recall.ai output media, Attendee, MeetingBaaS) | Bridge their audio stream into a room | Direct WebSocket fit; a MeetingBaaS speaking bot is Pipecat-based | WebSocket transport | Not applicable | Not applicable |

Notes from earlier meeting research that still govern this: Google Meet Media API is scheduled to be turned off on 2027-01-15; Zoom RTMS is receive-only; Teams official bots need Windows and .NET; Zoom's Meeting SDK needs an on-behalf-of token for external meetings since 2026-03-02; dial-in works only when the organiser has dial-in numbers enabled. So the order for meetings is dial-in first, a self-hosted browser bot second (Attendee is Elastic License 2.0, joinly is MIT), and Recall.ai third. All three feed the same runtime audio contract; the runtime choice matters little as long as it accepts a WebSocket or SIP audio source. Pipecat and LiveKit accept both; carrier-run speech accepts only the dial-in route.

## 5. Recommended order of adapters and what would change it

**Order.**

1. **Contract and carrier-run speech adapter first (Twilio ConversationRelay).** It is the smallest adapter, proves the contract, the engine's per-turn call, interruption feedback and transfer, and gives the A/B baseline. This is a sequencing change inside the first epic, not a change of runtime choice: the LiveKit adapter is still the first full runtime.
2. **LiveKit Agents JS** against the same contract, with SIP trunks for three carriers (Twilio, Telnyx, Plivo are documented as tested by LiveKit).
3. **Pipecat sidecar**, with WebSocket carriers and local models.
4. **Telnyx Conversation Relay** as a second carrier-run adapter.
5. **OpenAI GPT-Live over SIP** as a speech-to-speech runtime, engine-assisted.
6. **Hosted platforms**, starting with ElevenLabs Speech Engine or Deepgram BYO-LLM, on demand.
7. **Home-built TypeScript runtime**, only if the criteria below are met.

D25 requires three phone providers to pass the same contract tests; with LiveKit SIP that is three trunks, and with Pipecat it is three serializers. Carrier-run speech adds a fourth and fifth path (Twilio, Telnyx) that do not count toward "three speech providers".

**What would change the recommendation.**

- If a single-container LiveKit self-host cannot be made reliable (host networking, UDP range, Redis, five processes) during the first spike, Pipecat becomes the first full runtime and LiveKit becomes optional, probably as a cloud-backed adapter.
- If the LiveKit Node SDK shows repeated regressions in transfer or turn handling in the A/B tests, move LiveKit behind Pipecat.
- If the LiveKit Model License or the self-hosted metering of turn detection becomes more restrictive, the adapter must use VAD and speech-to-text endpointing only, which lowers quality; Pipecat's open Smart Turn model then has an advantage.
- If a large vendor opens up a TypeScript voice framework (D34 anticipates this), add it as another implementation and run it through the same tests.
- If operators mostly want no audio path of their own, carrier-run speech or hosted platforms move up.
- If both LiveKit and Pipecat fail on noisy-line quality or footprint, the home-built runtime becomes justified, starting from the carrier-run path.
- If Twilio changes ConversationRelay pricing or provider lists, the baseline role changes, not the order.

## 6. How to A/B test runtimes inside Cardea

**Principle.** Compare runtimes by what a caller experiences and what the operator pays, measured outside the runtime, with everything else held constant.

**Design.**

1. **Same inputs.** A scenario library of scripted callers: recorded or synthesised audio for each scenario (legitimate lead, sales pitch, wrong number, caller who interrupts, caller with accent or noise, long silence, caller asks for a human). Store the audio, the expected screening outcome and the reference transcript. Replay the same audio to each runtime through the same path (a test SIP call or a carrier test number), with the same line impairments if any.
2. **Same brain.** The same engine version, screening rules and prompts, with the engine returning deterministic text for scripted turns where the test is about audio, and the real engine where the test is about task success.
3. **Same providers where possible.** For cascaded runtimes (LiveKit, Pipecat, home-built) use the same speech-to-text, text-to-speech and LLM vendors, so the comparison isolates the runtime. Carrier-run, speech-to-speech and hosted runtimes cannot be matched, so compare them end to end and label the result "different speech stack".
4. **Measure from outside.** Record the test call on the caller side as a two-channel file (caller and receptionist). Compute latency from that audio (end of caller speech to first receptionist audio), not from runtime logs, because runtimes define "first audio" differently. Also keep each runtime's own events for diagnosis.
5. **Enough runs.** Run each scenario many times (at least 30 per runtime per scenario, an estimate to refine after seeing the variance), interleaved in time to even out provider load, and report median and 95th percentile, not means.

**Metrics.**

| Metric | How measured |
|---|---|
| Latency to first audio | From the two-channel recording: end of caller speech to first receptionist audio; also the runtime's per-stage times |
| Interruption handling | Time from caller barge-in to receptionist silence; whether the engine received the "heard so far" text; whether the runtime wrongly stopped on a backchannel such as "mm-hm" |
| Word error rate | Reference transcript versus the runtime's transcript for the caller audio; also a fixed external transcription of the recording as a runtime-independent check |
| Task success | Did the call reach the expected outcome (correct forward, message taken with required fields, correct decline or hold), judged by rules, with a language-model judge for free-text fields, spot-checked by a person |
| Turn quality | Rate of cut-offs (receptionist spoke before the caller finished) and of dead air longer than a threshold |
| Cost per minute | Provider metering and carrier invoices per call, divided by call duration, plus an estimate for compute |
| Reliability | Call setup failures, dropped calls, transfer failure rate |

**Where it lives in Cardea.** Each runtime already emits the uniform event stream (section 2). An "experiment" setting routes a share of real or test calls to runtime A or B per receptionist; the operator sees a comparison report. For real calls, randomise per call and disclose in the recording notice only what policy requires. The first version should be test-call only.

**Existing tools (found 2026-12-12).**

- Open source: ServiceNow EVA (MIT, 249 stars, created 2026-03, pushed 2026-12-12): end-to-end evaluation of spoken multi-turn conversations with a pluggable user simulator, and a paper (EVA-Bench, arXiv 2605.13841) with an interruption score based on how fast the agent yields. A small Apache-2.0 project, PanchoVoice (1 star), simulates a caller with real audio and scores latency, barge-in, word error rate and tool calls. `voice-eval-toolkit` (MIT, 0 stars) targets barge-in and load on LiveKit and SIP. `voice-eval` (Apache-2.0, 7 stars) gives scenario regression tests with latency gates. The small projects are too young to depend on, but their metric definitions are reusable. LiveKit has built-in text tests (pytest or Vitest) and a cloud simulation product that can run over audio, billed per turn (Build plan includes 60 audio simulation turns; Ship and Scale $0.05 per turn).
- Hosted: Coval, Hamming, Cekura, Roark and Bluejay sell simulated-caller testing and monitoring. Cekura lists about $0.25 per test minute and Roark about $0.15 per simulated minute in vendor-written comparisons; Hamming does not publish prices. These prices were not confirmed from the vendors' own pages. Cekura has also published orchestration benchmarks (Retell, Vapi, Pipecat, LiveKit and others), which were not read and come from a vendor with a commercial interest.

Recommendation: build a small in-repo replay harness (scenario files, a test-call driver, two-channel recording, the metrics above), borrow definitions from EVA, and treat hosted tools as optional extras.

## 7. Diagrams

### 7.1 Overall architecture

```mermaid
flowchart LR
  subgraph Sources["Carriers and meeting platforms"]
    C1["Phone carriers: SIP trunk, media WebSocket, text relay"]
    M1["Meeting platforms: dial-in number, browser guest, hosted bot"]
  end
  subgraph Runtimes["Channel and voice runtime adapters"]
    R1["LiveKit Agents JS"]
    R2["Pipecat sidecar"]
    R3["Carrier-run speech"]
    R4["Speech-to-speech and hosted"]
  end
  subgraph Core["Cardea core"]
    E["Conversation engine: turns, screening rules, decisions"]
    MEM["Memory: built-in store and memory adapters"]
    RU["Rules and policy per receptionist"]
    CAL["Calendar adapters"]
    MOD["Model, speech and carrier adapters"]
  end
  subgraph Control["Control surfaces"]
    CLI["CLI"]
    API["Operator API"]
    MCP["MCP server"]
  end
  C1 --> R1
  C1 --> R2
  C1 --> R3
  C1 --> R4
  M1 --> R1
  M1 --> R2
  M1 --> R4
  R1 --> E
  R2 --> E
  R3 --> E
  R4 --> E
  E --> MEM
  E --> RU
  E --> CAL
  E --> MOD
  CLI --> API
  MCP --> API
  API --> Core
```

### 7.2 Inbound call

```mermaid
sequenceDiagram
  participant Caller
  participant Carrier
  participant RT as Voice runtime
  participant Eng as Cardea engine
  participant Mem as Memory
  participant Op as Operator phone
  Caller->>Carrier: Dials the receptionist number
  Carrier->>RT: Call arrives (SIP, media socket or relay)
  RT->>Eng: start session (receptionist, caller id, recording setting)
  Eng->>Mem: Recall caller history
  Eng-->>RT: Greeting text, plus recording notice if on
  RT-->>Caller: Speaks greeting
  loop Screening turns
    Caller->>RT: Speaks
    RT->>Eng: Turn transcript
    Eng-->>RT: Reply text (streamed)
    RT-->>Caller: Speaks reply
    Note over Caller,RT: Caller may interrupt, runtime stops and reports what was heard
  end
  Eng->>Eng: Decide: forward, take message, or decline (hold for review by default)
  alt Forward
    Eng-->>RT: transfer(warm)
    RT->>Op: Dials operator
    RT-->>Op: Briefing from the engine
    Op-->>RT: Accepts
    RT->>Caller: Connects caller and operator
  else Operator unavailable or declines
    RT-->>Eng: transfer failed
    Eng-->>RT: Take a message
    RT-->>Caller: Speaks message prompt and confirms
  end
  RT->>Eng: Call ended (reason, duration, metrics)
  Eng->>Mem: Write summary, outcome and contact notes
```

### 7.3 Meeting

```mermaid
sequenceDiagram
  participant Cal as Calendar adapter
  participant Eng as Cardea engine
  participant Mem as Memory
  participant Join as Meeting join adapter
  participant RT as Voice runtime
  participant Mtg as Online meeting
  Cal->>Eng: Invite arrives (time, organiser, join details)
  Eng->>Mem: Look up organiser and context
  Eng->>Eng: Decide to attend per policy (or hold for approval)
  alt Invite has a dial-in number
    Eng->>Join: join(dial-in, meeting id, passcode)
    Join->>RT: Outbound call with DTMF
    RT->>Mtg: Phone leg joins
  else Browser guest or hosted bot
    Eng->>Join: join(url)
    Join->>Mtg: Bot joins as a guest
    Join->>RT: Audio stream in and out
  end
  loop During the meeting
    Mtg->>RT: Participant audio
    RT->>Eng: Transcript turns
    Eng-->>RT: Spoken reply when addressed or policy says so
    RT-->>Mtg: Speaks
  end
  Eng->>Join: leave()
  Join->>Mtg: Leaves
  Eng->>Mem: Write summary, decisions and follow-ups
```

### 7.4 Adapter layering for A/B

```mermaid
flowchart TB
  subgraph Test["A/B harness"]
    SC["Scripted caller audio and scenarios"]
    SC1["Fixed call script, same audio replayed"]
  end
  subgraph A["Runtime A: LiveKit"]
    A1["LiveKit adapter"] --> A2["SIP, VAD, turn model, plugins"]
  end
  subgraph B["Runtime B: Pipecat"]
    B1["Pipecat adapter"] --> B2["WebSocket, VAD, Smart Turn, services"]
  end
  subgraph Same["Same for both"]
    ENG["Cardea engine and screening script"]
    PROV["Same speech and LLM providers where the runtime allows"]
    MET["Uniform event and metric stream"]
  end
  SC --> SC1
  SC1 -->|test call| A1
  SC1 -->|test call| B1
  A1 --> ENG
  B1 --> ENG
  A1 --> MET
  B1 --> MET
  A2 --> PROV
  B2 --> PROV
  MET --> REP["Report: latency, interruption, word error rate, task success, cost"]
```

## 8. Open questions and what could not be verified

- **Turn-detector licence.** Only a summary of the licence text was read. Whether a self-hosting operator downloading the model on first run satisfies it, and whether the cloud-metered `v1` terms apply to an MIT project's users, needs the full text read and possibly a question to the vendor.
- **Single-container LiveKit.** Documentation says Redis is optional for the server alone and required for the SIP service; no source states that server, SIP, Redis and a worker can share one container, or that bridge networking works with the UDP ranges. Needs a spike.
- **Egress footprint** for audio-only recording is not documented; an in-agent audio tap may be simpler.
- **Warm transfer in the Node SDK** is present in source and on the task page but contradicted by an older docs page; its reliability needs a test. The prebuilt task is under `beta` in the repository.
- **Pipecat image size and Node-to-Python latency** were not measured. Whether Pipecat's SIP transport is current is unconfirmed (the transports page omits it).
- **Smart Turn v3 in Node** through onnxruntime was not tested; sherpa-onnx streaming latency on CPU was not tested.
- **Telnyx, Plivo and Vonage prices** were not re-fetched on 2026-12-12; Telnyx figures come from the 2026-12-11 notes and search-result snippets. Telnyx Conversation Relay wire compatibility with Twilio, transfer and recording are not documented on the pages read.
- **OpenAI GPT-Live**: whether reasoning-model tokens are billed separately, recording options, and concurrency limits were not found. It is not in the JavaScript Agents SDK as far as a code search showed.
- **Hosted platforms**: Bland's current price, and whether Vapi and Retell can send DTMF to a meeting dial-in, were not checked.
- **Hosted evaluation tool prices** come from vendor comparison pages.
- **Terms of service** for automated participants in Zoom, Meet and Teams were not found; flag to legal before the browser-bot adapter.
- **Cost of a small host** ($5 to $20 per month) and the 300 minutes per month volume are assumptions.
- **Conversation quality** (naturalness, turn-taking) of every runtime is untested; the matrix scores facts, not call quality.

## 9. Sources

Checked on 2026-12-12 unless marked.

Repositories and packages (GitHub API and npm registry):
- https://github.com/livekit/agents-js (and npm `@livekit/agents` 1.12.0, `@livekit/local-inference` 0.3.2, `@livekit/rtc-node` 1.2.4)
- https://github.com/livekit/agents, https://github.com/livekit/livekit, https://github.com/livekit/sip, https://github.com/livekit/egress
- https://github.com/pipecat-ai/pipecat, https://github.com/pipecat-ai/smart-turn
- https://github.com/openai/openai-agents-js (npm `@openai/agents` 0.23.2)
- https://github.com/vercel/ai (npm `ai` 7.1.5), https://github.com/cloudflare/agents (npm `agents` 0.36.0)
- https://github.com/linedesk/linedesk, https://github.com/dograh-hq/dograh, https://github.com/attendee-labs/attendee, https://github.com/joinly-ai/joinly, https://github.com/Vexa-ai/vexa
- https://github.com/ServiceNow/eva, https://github.com/Gordon-Web-Studio/panchovoice, https://github.com/AQIB-NAWAB/voice-eval-toolkit, https://github.com/rand0wn/voice-eval

Documentation and pricing pages:
- https://docs.livekit.io/agents/prebuilt/tasks/warm-transfer/
- https://docs.livekit.io/telephony/features/transfers/warm/
- https://docs.livekit.io/agents/logic/turns/turn-detector/
- https://huggingface.co/livekit/turn-detector (licence file linked from the model page)
- https://docs.livekit.io/home/self-hosting/deployment/
- https://docs.livekit.io/home/self-hosting/sip-server/
- https://docs.livekit.io/home/self-hosting/egress/
- https://docs.livekit.io/telephony/connectors/
- https://docs.livekit.io/agents/models/stt/
- https://docs.livekit.io/agents/start/testing/
- https://livekit.com/pricing
- https://ai-sdk.dev/docs/ai-sdk-core/speech, https://ai-sdk.dev/docs/ai-sdk-core/transcription, https://ai-sdk.dev/docs/ai-sdk-core/realtime
- https://openai.github.io/openai-agents-js/guides/voice-agents/
- https://developers.openai.com/api/docs/guides/realtime-sip
- https://developers.openai.com/api/docs/pricing
- https://www.twilio.com/docs/voice/conversationrelay
- https://www.twilio.com/docs/voice/conversationrelay/websocket-messages
- https://www.twilio.com/en-us/voice/pricing/us
- https://telnyx.com/products/conversation-relay
- https://telnyx.com/release-notes/voice-ai-websocket-conversations
- https://developers.deepgram.com/docs/voice-agent
- https://deepgram.com/pricing
- https://elevenlabs.io/docs/overview/capabilities/speech-engine
- https://elevenlabs.io/pricing/api
- https://www.ultravox.ai/pricing
- https://vapi.ai/pricing
- https://www.retellai.com/pricing
- https://developers.cloudflare.com/agents/communication-channels/voice/
- https://aistudio.google.com/docs/live-api (redirected from ai.google.dev)
- https://aistudio.google.com/docs/pricing
- https://docs.pipecat.ai/guides/learn/transports
- https://docs.pipecat.ai/server/services/supported-services

Secondary (search results, vendor-written, not confirmed against vendor pages):
- Voice agent testing comparisons: https://www.coval.ai/blog/best-voice-agent-testing-platforms/, https://www.stork.ai/blog/voice-agent-testing-tools-compared, https://www.cekura.ai/blogs/hamming-alternative
- EVA-Bench paper: https://arxiv.org/html/2605.13841v1
- Telnyx pricing summaries: https://telnyx.com/pricing/voice-ai-agents

From earlier research notes (checked 2026-12-11, not re-fetched): Telnyx, Plivo and Vonage telephony details, Bland and Synthflow pricing, meeting bot facts (Recall.ai, Attendee, Vexa, MeetingBaaS, Zoom, Teams and Google Meet announcements), sherpa-onnx and local model licences.
