# Reuse brief: build versus reuse (D29, D33)

Distilled from four research notes written on 2026-12-11 (voice and telephony, meetings and products, engine memory and control, channels). **Star counts, versions, licences and prices below are as found on 2026-12-11 and are unverified beyond that date; treat every one as a pointer to check, not a fact to build on.** Items marked UNVERIFIED were not confirmed even then. Cardea wraps what exists behind its adapters and builds only the glue, the policy and the safety rules (D29). Existing receptionist projects are studied, not forked.

## 1. Voice runtime (real-time loop: voice activity, turn taking, barge-in, media)
- **Reused (D31): Pipecat** (BSD-2-Clause, Python, about 17.7k stars, v1.18.0). Why: the largest service list (cloud and local STT, TTS and LLM), telephony serializers for Twilio, Telnyx, Plivo, Vonage and Exotel over plain WebSocket (no SIP server, no UDP range), open Smart Turn model, a warm-transfer example. Runs as a Python sidecar supervised inside the container.
- **Reused (D31): LiveKit Agents** (Apache-2.0, TypeScript SDK `agents-js` about 985 stars, plugins 1.12.0; Python SDK about 15.6k stars). Why: same language as Cardea, plugin system for STT, LLM and TTS, turn detection, MCP client, a test harness. Pairs with LiveKit SIP (Apache-2.0, Go) for one SIP layer with any trunk.
- **Cardea builds:** the `voice_runtime` adapter contract and two adapters, the engine as the brain called once per turn (`TurnHandler`), the mapping from Cardea's adapter settings to each framework, the recording tap. Open design question for the next epic: expose the engine as an OpenAI-compatible chat endpoint so any runtime can use it.
- **Rejected, with reasons:**
  - Vocode (MIT, stale since 2024)
  - Bolna (Twilio and Plivo oriented server app, not a library)
  - TEN framework (licence adds conditions that bar open use)
  - FastRTC (demo grade)
  - OpenAI Agents SDK voice (locked to OpenAI Realtime)
  - a DIY Node loop (reinvents turn detection, barge-in and echo handling, which the operator said not to). jambonz needs drachtio, FreeSWITCH, rtpengine, MySQL and Redis: not one container.
- **Unknowns and unverified:**
  - `agents-js` lags the Python SDK (warm transfer is Python-only, beta).
  - No local STT or TTS plugin in `agents-js` (use an OpenAI-compatible endpoint or write a plugin).
  - LiveKit's adaptive interruption is metered when self-hosted.
  - CPU cost and Node availability of the open turn-detector model (UNVERIFIED).
  - Image size with local models (1 to 3 GB, UNVERIFIED).
  - Self-host footprint of LiveKit is four processes plus Redis and a UDP range.
- **Sources:**
  - https://github.com/pipecat-ai/pipecat
  - https://github.com/livekit/agents
  - https://github.com/livekit/agents-js
  - https://github.com/livekit/sip
  - https://docs.livekit.io/agents/models/
  - https://docs.livekit.io/telephony

## 2. Telephony carriers and numbers (`numbers`, phone `channel`)
- **Reused:** Twilio, Telnyx and Plivo as the first three carriers (all tested trunks for LiveKit SIP; Twilio and Telnyx have official MIT Node SDKs). Vonage as a fourth candidate (WebSocket, 16k PCM). Why: one SIP layer or native WebSocket media streams cover all three; number search and purchase is each carrier's REST API.
- **Cardea builds:** the `numbers` contract and one adapter per carrier (search, buy, bind to `public_base_url`), the phone `channel` adapter per carrier, transfer and recording behaviour per carrier, and the three-provider contract suites (D24, D25).
- **Rejected, with reasons:**
  - hosted voice platforms as the core (Vapi, Retell, Bland, Synthflow, ElevenLabs Agents, Deepgram Voice Agent: roughly $0.05 or more per minute on top of models, not self-hostable, cannot offer three STT, TTS and LLM adapters)
  - they remain possible as one optional runtime later. Asterisk and FreeSWITCH (heavy to run and, for Asterisk, GPL).
- **Unknowns and unverified:**
  - SignalWire, Bandwidth and Vonage number and recording APIs (UNVERIFIED).
  - Plivo recording API (UNVERIFIED).
  - Per-country number and consent rules.
  - Whether REFER transfer is enabled on each account (Twilio charges per REFER). Prices seen: Twilio inbound about $0.0085 per minute, Telnyx voice about $0.002 per minute (as found, unverified).
- **Sources:**
  - https://www.twilio.com/en-us/voice/pricing/us
  - https://developers.telnyx.com
  - https://docs.livekit.io/telephony
  - https://github.com/twilio/twilio-node

## 3. Model abstraction (`llm`, `stt`, `tts`)
- **Reused (D33): Vercel AI SDK** (`ai` 7.x, Apache-2.0, three dependencies, peer `zod` 4). Why: one interface over many providers (OpenAI, Anthropic, Google, Groq, Mistral and an OpenAI-compatible provider for Ollama, vLLM, LM Studio and OpenRouter), structured output, tool calling, batch and streaming transcription. It sits behind Cardea's own `llm` adapter so the engine never imports `ai` types outside one file.
- **Local models:** sherpa-onnx (Apache-2.0, Node addon, VAD and offline ASR and TTS on CPU), whisper.cpp and faster-whisper (MIT), speaches (MIT, OpenAI-compatible STT and TTS server), Kokoro (Apache-2.0). Piper's original repository is archived and its successor is GPL-3.0: run only as a separate process if at all.
- **Cardea builds:** the `llm`, `stt` and `tts` contracts (streaming, and a no-tools marker for untrusted text), three adapters of each (one local), and conformance suites written before any contract freezes.
- **Rejected, with reasons:**
  - LangChain.js (heavy, graph oriented), Mastra (heavy, ee directories under another licence), LlamaIndex.TS (archived), LiteLLM (a Python proxy service
  - offered only as an OpenAI-compatible endpoint the operator runs), the Claude Agent SDK (licence not OSS-clean for an MIT project), TanStack AI (viable, smaller ecosystem).
- **Unknowns and unverified:**
  - AI SDK speech: checked for PANT-2511 (2026-12-14). `generateSpeech` is a stable export of `ai` 7.1.5 and is used by `tts.openai` with `@ai-sdk/openai` 4.0.134 (both Apache-2.0, already dependencies). `@ai-sdk/google` 4.0.139 gives WAV or raw samples only; MP3 from it would need an encoder, and none was added.
  - Whether the Ollama community providers match AI SDK 7's provider spec.
  - Streaming TTS and streaming Parakeet latency on CPU (UNVERIFIED). Moonshine's licence is NOASSERTION: check before use.
- **Sources:**
  - https://ai-sdk.dev/docs/ai-sdk-core/transcription
  - https://ai-sdk.dev/providers/ai-sdk-providers
  - https://github.com/k2-fsa/sherpa-onnx
  - https://github.com/speaches-ai/speaches

## 4. Memory
- **Built (D18):** the built-in memory is Cardea's own SQLite store per receptionist: turns, contact facts with provenance, entities and relations as adjacency tables, FTS5 for keyword recall (verified present in `node:sqlite` on Node 24.18.1). `sqlite-vec` (MIT or Apache-2.0, pre-1.0) is an optional upgrade for semantic recall, never required.
- **Reused as external adapters (D33):** mem0 OSS (Apache-2.0, `mem0ai` on npm, user and agent scoping fits receptionist isolation) and a generic MCP memory server (a JSON knowledge graph, wrappable through an MCP client). Later: Graphiti or Zep (Apache-2.0, needs a graph database).
- **Rejected, with reasons:**
  - Letta (a whole agent runtime
  - its self-host image is described as no longer actively supported), Cognee and LangMem (no TypeScript SDK found), Mastra Memory (ideas to copy, not a dependency).
- **Unknowns and unverified:**
  - Mem0 Node SDK maintenance cadence against the Python project.
  - Its default vector store is in memory and not durable.
  - Supermemory self-host story.
  - Zep community edition status.
- **Sources:**
  - https://github.com/mem0ai/mem0
  - https://github.com/getzep/graphiti
  - https://github.com/modelcontextprotocol/servers
  - https://github.com/asg017/sqlite-vec

## 5. Control surfaces (operations behind CLI, API and MCP, D27)
- **Reused (D33):** the official MCP TypeScript SDK (v2 packages `@modelcontextprotocol/server` and its Fastify adapter; v1 `@modelcontextprotocol/sdk`, MIT, receives fixes for at least six months after v2), `fastify-type-provider-zod` and `@fastify/swagger` (MIT) for validated routes and OpenAPI, Zod 4 for every schema.
- **Cardea builds:** the operation type and registry (about fifty lines of types), and three thin generators: API routes, MCP tools, CLI commands. No single library turns one Zod definition into CLI, REST and MCP, so this glue is ours. Security rules follow the MCP authorization notes: bearer in the header only, Host validation, scopes, audit, tool text treated as untrusted.
- **Rejected, with reasons:**
  - oRPC or tRPC for this (oRPC's MCP package is beta only), community Fastify MCP plugins (`fastify-mcp`, `@platformatic/mcp`: more dependencies than the official adapter), OpenAPI-to-MCP code generators (hand-checked descriptions matter here).
- **Unknowns and unverified:**
  - MCP SDK v2 stability in practice (about five months old.
  - The F6b spike decides, fallback v1).
  - Whether its Fastify adapter works with Fastify 5 and the Zod type provider together.
  - Stateless versus session mode for server-initiated notifications.
  - OAuth 2.1 and protected-resource metadata are needed only for remote MCP clients and are not built.
- **Sources:**
  - https://github.com/modelcontextprotocol/typescript-sdk
  - https://modelcontextprotocol.io/specification/draft/basic/authorization
  - https://github.com/turkerdev/fastify-type-provider-zod

## 6. Wizard, CLI, config, adapter shape, secrets
- **Reused (D33):** `@clack/prompts` (MIT, wizard prompts with masked secret input), `commander` (MIT, no dependencies, CLI), Zod 4 (settings and wizard schemas). The wizard is driven by each adapter's settings schema, not hand-written per adapter.
- **Cardea builds:** the adapter descriptor (id, capability, settings schema, secrets, wizard steps, `doctor`, factory), registry, resolver and conformance harness. No library implements all of it; the shape borrows from Airbyte's `spec` and `check`, Home Assistant's config flow steps and n8n's credential classes (shape only; n8n's licence forbids copying code).
- **Secrets:** a file at mode 0600 or environment variables, with Docker secrets through `*_FILE`, as the built-in adapter; optional later: OS keyring (`@napi-rs/keyring`), age or SOPS, Infisical or OpenBao, Portunus in Pantheon mode. `keytar` is archived. A 0600 file protects against other local users only.
- **Rejected, with reasons:**
  - inquirer (more dependencies), enquirer (stale), citty and yargs (alternatives, no gain), `c12` and `conf` (a Zod plus file and environment merge is enough).
- **Unknowns and unverified:**
  - Backstage and Home Assistant details were recalled, not fetched.
- **Sources:**
  - https://github.com/bombshell-dev/clack
  - https://github.com/tj/commander.js
  - https://docs.airbyte.com/platform/understanding-airbyte/airbyte-protocol
  - https://docs.n8n.io/integrations/creating-nodes/build/reference/credentials-files/

## 7. Channels and interop (`channel`, A2A, D30, D32)
- **Reused (D33), next epics:** the Vercel Chat SDK (MIT, `chat` 4.x, about 2.5k stars, adapters for Slack, Teams, Google Chat, Discord, Telegram, WhatsApp, Gmail and more; text only) behind the `channel` message kind; the A2A SDK `@a2a-js/sdk` (Apache-2.0, A2A spec 1.0) for exposing a receptionist as an agent teammate; MCP for the tool surface.
- **Cardea builds:** the `channel` capability (kinds `message` and `live`, declared features), the normalised `Turn` and `Reply` types with interrupt and partial events, and contact identity linking: identities as (channel, normalised external id) rows mapped to one contact, linked only by verified proof or operator approval (caller-id alone is spoofable). Identity and memory are keyed on contact and receptionist, never on a channel session. The Chat SDK has no cross-platform identity and no audio, so voice stays a separate kind.
- **Studied, not adopted:** OpenClaw (MIT, huge, own gateway and session model; its `identityLinks` is the closest precedent), Hermes Agent (Python), Letta channels. Treat OpenClaw and Hermes as peers over A2A or MCP.
- **Rejected, with reasons:**
  - Botpress (cloud oriented), Chatwoot (Rails, Postgres and Redis service), Matrix bridges (AGPL-3.0 and a homeserver), ACP from IBM (archived into A2A), Twilio Conversations as a core (vendor lock
  - possible as one adapter).
- **Unknowns and unverified:**
  - Chat SDK is about one year old and moves fast (pin versions).
  - Its webhook-first model against long-lived connections.
  - Chatwoot's contact model (UNVERIFIED).
- **Sources:**
  - https://github.com/vercel/chat
  - https://chat-sdk.dev/docs/contributing/building
  - https://github.com/a2aproject/a2a-js
  - https://docs.openclaw.ai/concepts/session
  - https://a2a-protocol.org/latest/specification/

## 8. Meetings (E3)
- **Order (D33):** tier A, dial in over the phone path when the invite carries a number (no new media code beyond DTMF, terms-clean, phone-quality audio, needs the organiser's dial-in enabled). Tier B, a browser-join adapter: joinly (MIT, Python, Chromium in Docker, MCP server without authentication; last push 2026-09-01) or Attendee (Elastic License 2.0, called over HTTP only; its code cannot be bundled or relicensed). Tier C, a hosted bot service adapter: Recall.ai (closed, per-hour pricing, best reliability).
- **Chosen for tier B (2026-12-13, checked in its repository and by running it):** joinly v0.5.4, MIT, `ghcr.io/joinly-ai/joinly@sha256:d19ca294eb24625d69d8069d0168cb5214af3652fbf721eb07480177eb4b9ea0` (amd64, arm64). It joins Zoom, Google Meet and Teams, transcribes and speaks by itself, and offers MCP over HTTP with no way to set a secret, so Cardea binds it to loopback. It answers "joined" while still in the waiting room and does not name a denial or a sign-in page. **Rejected:** Attendee: its Elastic License 2.0 is not an open-source licence, and joinly does what is needed.
- **Chosen for tier C (2026-12-14, checked in its documentation, not yet against the real service):** Recall.ai, over plain HTTPS. It plays MP3 files only, so speech comes from Cardea's own `tts`; it sends transcripts per bot, signed, but a bot's state to one address per account, so Cardea asks for that. Without storage it transcribes English only.
- **Adopted with them:** `@modelcontextprotocol/client` 2.5.0 (Apache-2.0) talks to joinly. The phone way in adds no package: it uses the carrier's SDK that the phone channel has. The hosted service is called over plain HTTPS.
- **Cardea builds:** the meeting-join contract on the `channel` live kind (`can_join_meeting`), join triggers, consent and announcement rules.
- **Rejected, with reasons:**
  - Google Meet Media API (turned off 2027-01-15 per Google), Zoom RTMS (receive only), a native Teams bot (Windows and .NET only), listen-only bots (Nylas Notetaker, Skribby) for a speaking screener.
- **Unknowns and unverified:**
  - Zoom external-guest joining after the 2026 token requirement.
  - Vexa's speak endpoint (sources conflict).
  - Platform terms on automated participants.
  - Zoom free-plan dial-in.
  - Telnyx Meeting API.
  - MeetingBaaS core licence.
- **Sources:**
  - https://github.com/joinly-ai/joinly
  - https://github.com/attendee-labs/attendee
  - https://recall.ai/pricing
  - https://docs.recall.ai/docs/real-time-webhook-endpoints
  - https://docs.recall.ai/docs/authenticating-requests-from-recallai
  - https://docs.recall.ai/docs/output-audio-in-meetings
  - https://docs.recall.ai/docs/zero-data-retention
  - https://developers.google.com/workspace/meet/release-notes

## 9. Calendar and existing receptionist projects
- **Calendar (D33):** one thin calendar adapter with Cal.com (API v2), Google, Microsoft and CalDAV implementations. Cal.com repo is MIT apart from `ee` folders (licence UNVERIFIED); Google and Microsoft are free but need OAuth or app registration and our own slot logic; tsdav for CalDAV.
- **Adopted in epic 3 (2026-12-14, from the installed packages):** `ical.js` 2.2.1 (MPL-2.0, used unchanged) reads iCalendar text for the feed and the CalDAV adapter; `tsdav` 2.5.2 (MIT) is the CalDAV client. The Google adapter sends its two kinds of requests itself, so it needs no package. Microsoft and Cal.com are deferred (question Q1 of that epic).
- **Studied, not forked:** Linedesk (MIT, TypeScript, LiveKit Agents, about 34 stars, created November 2026: the closest match, very young), LobbyStack (MIT, voice locked to one vendor, SaaS and billing mixed in), Dograh (BSD-2, Python on Pipecat, a provider abstraction and MCP server worth reading), smitline (Apache-2.0, calls plus meetings through joinly), answerline, open-receptionist. AIReceptionist is AGPL-3.0 and stale. None combines a screening conversation with memory, phone and meetings, adapters for every capability, isolated receptionists and an operator API and MCP.
- **Live 3D face (PANT-3421, 2026-12-24, from the installed packages):** `three` 0.188.0 (MIT) draws a character's 3D model in the operator UI and `@pixiv/three-vrm` 3.7.0 (MIT) reads VRM (bones, expressions, look-at). Both load only when a character has a model, as a chunk of their own. Cardea builds only the motion, which the app shares with the meeting camera (state to expression, mouth shapes from the audio, PANT-3422), and the fallbacks.
- **Hosted baseline:** prices from blog aggregators vary (about $0.35 to $0.50 per minute or $1 to $2 per call); verify on vendor pages. Google Call Screen, Otter and Fireflies were not verified.
- **Sources:**
  - https://github.com/linedesk/linedesk
  - https://github.com/dograh-hq/dograh
  - https://github.com/kaelorlabs/smitline
  - https://cal.com/docs/api-reference/v2/introduction
