---
epic: cardea-s17-seeing
generated: 2026-12-22
base: origin/dev b3e91cd4
---

# Research brief: the receptionist sees

## 1. Summary

Nothing in Cardea takes in a picture today: the joiner taps incoming audio only, and the conversation engine and the model adapters carry text. Prices are low enough that cost does not decide the design. Privacy, prompt injection through pictures, and whether Meet's page lets us read the video at all decide it. Taking one still when asked fits the existing "background thought" road better than sending live video to the speaking model.

## 2. Key files

Paths are relative to `apps/receptionist/src/` unless they start with `packages/` or `docs/`.

| What | Today | Where |
|---|---|---|
| Incoming media | `installReceivers` wraps `RTCPeerConnection` and listens for `track`; `tap` returns at once unless `track.kind === 'audio'` | `adapters/channel/meet-browser/remote-audio.ts` |
| Decoding | Meet takes the encoded audio off its receivers and decodes it itself, so the receivers' own tracks are silent. The same may be true of video; nobody has checked | same file, comment above the `AudioWorkletNode` proxy |
| Outgoing camera | A 1280x720 canvas at 15 fps in the same page, with a state badge | `adapters/channel/meet-browser/meet-page.ts` |
| Window size | 1280x900, on a hidden 1280x800 display. Meet sends a smaller picture to a smaller tile, so a shared page may arrive below its own size | `adapters/channel/meet-browser/attach.ts:97`, `display.ts` |
| Joiner contract | `TextMeetingMedia` has optional methods (`sendChat`, `onHearing`, `pcm`), absent where a way in cannot do it | `contracts/meeting.ts` |
| Content parts | `text`, `audio`, `dtmf`, with an origin: `party`, `tool`, `memory`, `system_notice`, `brain`. No image | `packages/conversation/src/turn.ts` |
| Model request | Messages are strings; an audio part is not rendered | `adapters/llm/render.ts` |
| Background thought | A slower model works while the talk goes on. The answer comes back as a data part on a later turn of the other party. It needs a turn: nothing in the engine speaks by itself when a thought is ready | `packages/conversation/src/loop/brain.ts`, `packages/conversation/README.md` |
| Speech-to-speech | A closed list of functions; `look_up` takes no arguments because code searches with the caller's own words. The realtime governor has no background brain | `packages/conversation/src/realtime/functions.ts`, `governor.ts` |
| Protected settings | A list of keys only a person at the terminal can change | `settings/protected.ts` |
| Notice and stop | The announcement, late arrivals told again, "stop recording" found by code | `meetings/behaviour/lines.ts`, `recording/stop-detector.ts` |
| Events | `data` holds ids, enums and numbers only; free text goes under `untrusted` with a fixed source | `events/types.ts` |
| Fake Meet page | A page served to headless Chromium at the Meet address, with frames sampled from it | `../test/adapters/meet-browser/live-face-camera.test.ts` |
| Safety catalogue | 108 numbered cases | `docs/research/conversation-safety-test-catalogue.md` |

Plans so far: s2 put video and screen sharing out of scope (`j3-browser-join.yaml`, `j3-hosted-bot-join.yaml`). s9 is the outgoing face. `s16-call-extras` is the receptionist sharing its own page. No story covers incoming video.

## 3. Google Meet

- Google's own Meet Media API, which gave programs live video, is deprecated and is switched off on 15 January 2027 ([Meet release notes](https://developers.google.com/workspace/meet/release-notes), read 22 Dec 2026). The page we already join with is the only way in.
- Not known, and only a real meeting can tell: whether the shown `<video>` element of a shared screen can be drawn to a canvas, or the picture comes out black. A screenshot of that tile by the browser driver works however Meet decodes, but includes Meet's own labels.

## 4. Models and prices

Read on 22 December 2026 from the providers' pages: [Google pricing](https://ai.google.dev/gemini-api/docs/pricing), [Google media resolution](https://ai.google.dev/gemini-api/docs/media-resolution), [Google live sessions](https://ai.google.dev/gemini-api/docs/live-session), [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing), [Anthropic vision](https://platform.claude.com/docs/en/build-with-claude/vision), [OpenAI pricing](https://developers.openai.com/api/docs/pricing).

**One still.** The estimate is one 1280x720 picture, 400 tokens of text in and 150 out.

| Model | Picture tokens | Price in / out per million | One look | 30-minute call, 6 looks | 30-minute call, 60 looks |
|---|---|---|---|---|---|
| Claude Haiku 5.5 | 1,196 (28-pixel patches) | $0.10 / $0.50 | $0.0002 | $0.001 | $0.014 |
| Gemini 3.5 Flash-Lite | 1,120 (high) | $0.30 / $2.50 | $0.0008 | $0.005 | $0.05 |
| Gemini 3.8 Flash, price from 1 Jan 2027 | 1,120 (high) | $1.50 / $7.50 | $0.0034 | $0.02 | $0.20 |

The Gemini 3.8 Flash price is half that until 31 December 2026. The table assumes no thinking tokens.

**Live video into the speaking model**, one frame a second, on top of the audio price:

| Model | Video per minute | 30 minutes |
|---|---|---|
| Gemini 4 Live, Gemini 3.8 Live | $0.002 | $0.06 |
| Gemini Live 1 | about $0.015 | $0.45 |
| gpt-live-1.2 | $0.02 | $0.60 |

- Google's live models take at most one frame a second. A session with audio and video is limited to 2 minutes unless context compression is turned on; audio alone has 15.
- On Google's unpaid service, submitted content is used to improve products, people may read it, and the terms say not to send personal information ([terms](https://ai.google.dev/gemini-api/terms), effective 23 March 2026). A picture of a meeting may only go to a paid key.
- Anthropic says its models may not be used to name people in pictures (vision page above). OpenAI's policy bars judging people by biometric data and inferring emotions at work ([policy](https://openai.com/policies/usage-policies/)). Google's bars using biometrics without legally required consent ([policy](https://policies.google.com/terms/generative-ai/use-policy)).
- **Not measured:** how long a look takes, how well small text is read at the size Meet delivers, and the load on a machine running two meetings.

## 5. Law

Public sources, read 22 December 2026. This is not legal advice.

| Rule | What it says | What it means here |
|---|---|---|
| EU AI Act, [Article 5](https://artificialintelligenceact.eu/article/5/) (1)(f) and (g), in force since February 2025 | Bans inferring emotions at work or in education (medical and safety reasons excepted), and sorting people by biometric data into race, politics, religion, union membership, sex life or orientation | Neither may exist as a feature or come out in an answer. A business meeting is often somebody's workplace |
| The same Act, [Article 50](https://artificialintelligenceact.eu/article/50/), since 2 August 2026 | People must be told they deal with an AI, and told when emotion recognition or biometric sorting is used on them | The spoken notice. We do neither of the second |
| The 2026 amendment ("AI Omnibus"), in force 27 July 2026 ([Commission](https://digital-strategy.ec.europa.eu/en/policies/regulatory-framework-ai)) | High-risk rules moved to December 2027 and August 2028; the bans stayed | No relief for this epic |
| GDPR [recital 51](https://gdpr-info.eu/recitals/no-51/) and [Article 9](https://gdpr-info.eu/art-9-gdpr/) | A photograph is biometric data only when processed by technical means that identify a person. It is still personal data, and can show health or belief | A lawful basis and a notice are needed even without face recognition |
| Illinois BIPA, [section 10](https://codes.findlaw.com/il/chapter-740-civil-liabilities/il-st-sect-740-14-10/) and [section 15](https://codes.findlaw.com/il/chapter-740-civil-liabilities/il-st-sect-740-14-15/) | Written notice and a written release before collecting a "scan of face geometry". Photographs are excluded | See the two cases below |
| Texas [CUBI](https://www.texasattorneygeneral.gov/consumer-protection/file-consumer-complaint/consumer-privacy-rights/biometric-identifier-act) | Notice and consent before capturing a record of face geometry for a commercial purpose | As Illinois; the state enforces it |

Two Illinois matters are open and matter here:

- In Doe v. Apple (S.D. Ill., order of 30 September 2026) the court held that a cropped picture of a face is not a biometric identifier, but left to a jury whether a list of numbers computed from a face is ([summary](https://www.recordinglaw.com/news/apple-photos-bipa-face-crops-ruling/); trial set for April 2027).
- A class action filed on 12 October 2026 says a general AI model scans face geometry simply by analysing a photo with a face in it ([law firm note](https://fkks.com/passle-post/not-just-a-selfie-the-new-bipa-theory-aimed-at-generative-ai/)). No ruling was found. If it succeeds, sending any face to a picture model could need a written release.

That is why the plan covers faces before a picture leaves the machine.

**Needs a lawyer:** whether a spoken notice is enough consent per country and state; whether covering faces on the machine is itself a scan; who is the controller when a guest shares somebody else's data; whether an impact assessment is needed; and what the operator must publish.

## 6. Pictures that give orders

- OWASP lists instructions hidden in pictures as a prompt-injection case and says defences for it are immature ([LLM01](https://genai.owasp.org/llmrisk/llm01-prompt-injection/)).
- A 2026 study found text in pictures got past safety training in 8% of tries on GPT-4o and 22% on Claude Sonnet 4.5, less than the same words as text (36% and 47%); tiny 6-pixel text almost never worked ([arXiv 2604.12371](https://arxiv.org/abs/2604.12371)). SCAM shows written words in a scene mislead current vision models ([arXiv 2504.04893](https://arxiv.org/abs/2504.04893)).
- So a rule in the prompt is not enough. The model that reads the picture needs no powers, and code must limit what its words can cause.

## 7. Constraints

- `maxToolCalls` stays 0. A look is a decision that code carries out, as a background thought is.
- The engine package knows nothing of meetings, Meet or files.
- Phone calls have no video. Only the Google Meet browser way in can ever offer it; joinly, the hosted bot and dial-in say they cannot.
- Tests open no window and load no real Meet page.

## 8. Risks

| Risk | Severity |
|---|---|
| Meet's page gives no readable picture, or a change to the page takes it away | high |
| A face is sent to a provider without the consent some places need | high |
| Words on a shared screen steer the conversation | high |
| Text on the shared page is too small to read at the tile size | medium |
| Capture or face covering slows the voice on a busy machine | medium |

## 9. Open questions

They are listed with options and a default in [plan.md](plan.md), section 7.
