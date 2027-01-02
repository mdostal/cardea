# Multi-Persona Receptionist Roster & Concurrent Meetings

Cardea can run multiple distinct receptionists in one install — each with its own persona, voice, screening rules, calendar, contact salt, and isolated memory store — and hold **simultaneous overlapping meetings** across the roster.

This guide shows a generic 3-persona roster example (**Wren**, **Rowan**, and **Nora** answering for **Example Co**).

## 1. Set the Install-Wide Concurrency Cap

Configure how many simultaneous meetings the entire Cardea install may hold across all receptionists (default `5`, range `1`–`50`):

```bash
cardea settings install set max_concurrent_meetings 5
```

If an install reaches this cap, new joins are refused cleanly with a clear `max_concurrent_meetings` message (never silently dropped).

## 2. Create the Multi-Persona Roster

Create one receptionist per persona so each keeps its own isolated SQLite store, memory, and contact graph:

```bash
cardea receptionist add wren --brand "Example Co"
cardea receptionist add rowan --brand "Example Co"
cardea receptionist add nora --brand "Example Co"
```

### Persona A: Wren (Front Desk & Screening)
- **Role:** Front-desk intake and general screening
- **Tone:** Warm, concise, and helpful
- **Voice:** OpenAI (`tts.openai`, supports MP3 and WAV)
- **Display name:** `Wren — Front Desk`
- **Opening line:** `Hi, I am Wren with the front desk.`

```bash
cardea settings set wren meetings.display_name "Wren — Front Desk"
cardea settings set wren meetings.opening_line "Hi, I am Wren with the front desk."
cardea settings set wren meetings.max_concurrent_meetings 2
```

### Persona B: Rowan (Technical Sales & Live Demo)
- **Role:** Technical discovery, architecture Q&A, and live demos
- **Tone:** Direct, knowledgeable, and pragmatic
- **Voice:** OpenAI (`tts.openai`, supports MP3 and WAV)
- **Display name:** `Rowan — Technical Demo`
- **Opening line:** `Hi, I am Rowan here to walk through your technical questions.`

```bash
cardea settings set rowan meetings.display_name "Rowan — Technical Demo"
cardea settings set rowan meetings.opening_line "Hi, I am Rowan here to walk through your technical questions."
cardea settings set rowan meetings.max_concurrent_meetings 2
```

### Persona C: Nora (Scheduling & Triage with Google Gemini TTS)
- **Role:** Scheduling, follow-up triage, and calendar coordination
- **Tone:** Friendly, organised, and clear
- **Voice:** Google Gemini TTS (`tts.google`, default model `gemini-3.8-flash-tts`, default prebuilt voice `Kore`; any voice name accepted by Google can be configured)
- **Audio format note:** `tts.google` outputs **WAV only** (`formats: ['wav']`). Use it on channels that accept WAV audio playback. Phone calls (`channel.phone-twilio`) and browser voice (`voice_runtime.livekit`) use their own streaming voice runtimes, and channels that require MP3-only finished audio need an MP3-capable TTS adapter such as `tts.openai`.
- **Display name:** `Nora — Scheduling`
- **Opening line:** `Hello, I am Nora here to help coordinate your schedule.`

```bash
cardea settings wizard nora tts
# Choose adapter: tts.google
# Choose model:   gemini-3.8-flash-tts (or gemini-3.8-flash-lite-tts)
# Choose voice:   Kore (or any other documented Gemini TTS voice)
# Enter or reuse your Google API key (stored in secrets, never in settings)

cardea settings set nora meetings.display_name "Nora — Scheduling"
cardea settings set nora meetings.opening_line "Hello, I am Nora here to help coordinate your schedule."
cardea settings set nora meetings.max_concurrent_meetings 2
```

## 3. Configure Persona Profiles in Screening Rules

Each receptionist's `response_rules.screening` block supports an optional `persona` object (`role`, `tone`, `bio`) rendered inside the trusted operator settings block:

```json
{
  "receptionistName": "Nora",
  "persona": {
    "role": "scheduling and intake triage",
    "tone": "warm, concise, and organised",
    "bio": "Coordinates follow-ups and intake calls for Example Co."
  }
}
```

## 4. Verify & Monitor Concurrent Meetings

Run `cardea doctor` to verify all receptionists, voices, and keys:

```bash
cardea doctor
```

Start the service and open the Operator UI (`apps/operator-ui`) to monitor simultaneous `in_meeting` sessions, live transcripts, and operator takeover controls across all receptionists.
