# Multi-Persona Receptionist Roster & Concurrent Meetings

Cardea can run multiple distinct receptionists in one install — each with its own persona, voice, screening rules, calendar, contact salt, and isolated memory store (D10) — and hold **simultaneous overlapping meetings** across the roster.

This guide shows a generic 3-persona roster example (**Ember**, **Mini Dostal**, and **Emily** using Google's **Fern** voice) with no personal secrets, emails, or real calendar URLs.

## 1. Set the Install-Wide Concurrency Cap

Configure how many simultaneous meetings the entire Cardea install may hold across all receptionists (default `5`, range `1`–`50`):

```bash
cardea settings install set max_concurrent_meetings 5
```

If an install reaches this cap, new joins are refused cleanly with a clear `max_concurrent_meetings` message (never silently dropped).

## 2. Create the Multi-Persona Roster

Create one receptionist per persona so each keeps its own isolated SQLite store, memory, and contact graph:

```bash
cardea receptionist add ember --brand "Example Corp"
cardea receptionist add mini-dostal --brand "Example Corp"
cardea receptionist add emily --brand "Example Corp"
```

### Persona A: Ember (Front Desk & Screening)
- **Role:** Front-desk intake and general screening
- **Tone:** Warm, concise, and helpful
- **Voice:** OpenAI (`tts.openai`) or local/cloned voice
- **Display name:** `Ember — Front Desk`
- **Opening line:** `Hi, I am Ember with the front desk.`

```bash
cardea settings set ember meetings.display_name "Ember — Front Desk"
cardea settings set ember meetings.opening_line "Hi, I am Ember with the front desk."
cardea settings set ember meetings.max_concurrent_meetings 2
```

### Persona B: Mini Dostal (Technical Sales & Live Demo)
- **Role:** Technical discovery, architecture Q&A, and live demos
- **Tone:** Direct, knowledgeable, and pragmatic
- **Voice:** OpenAI (`tts.openai`) or custom voice
- **Display name:** `Mini Dostal — Technical Demo`
- **Opening line:** `Hi, I am Mini Dostal here to walk through your technical questions.`

```bash
cardea settings set mini-dostal meetings.display_name "Mini Dostal — Technical Demo"
cardea settings set mini-dostal meetings.opening_line "Hi, I am Mini Dostal here to walk through your technical questions."
cardea settings set mini-dostal meetings.max_concurrent_meetings 2
```

### Persona C: Emily (Scheduling & Triage with Google Fern Voice)
- **Role:** Scheduling, follow-up triage, and calendar coordination
- **Tone:** Friendly, organised, and clear
- **Voice:** Google Gemini TTS (`tts.google`) with the **Fern** voice (`gemini-2.5-flash-preview-tts`, voice `Fern`)
- **Display name:** `Emily — Scheduling`
- **Opening line:** `Hello, I am Emily here to help coordinate your schedule.`

```bash
cardea settings wizard emily tts
# Choose adapter: tts.google
# Choose model:   gemini-2.5-flash-preview-tts
# Choose voice:   Fern
# Enter or reuse your Google API key (stored in secrets, never in settings)

cardea settings set emily meetings.display_name "Emily — Scheduling"
cardea settings set emily meetings.opening_line "Hello, I am Emily here to help coordinate your schedule."
cardea settings set emily meetings.max_concurrent_meetings 2
```

## 3. Configure Persona Profiles in Screening Rules

Each receptionist's `response_rules.screening` block supports an optional `persona` object (`role`, `tone`, `bio`) rendered inside the trusted operator settings block:

```json
{
  "receptionistName": "Emily",
  "persona": {
    "role": "scheduling and intake triage",
    "tone": "warm, concise, and organised",
    "bio": "Coordinates follow-ups and intake calls for Example Corp."
  }
}
```

## 4. Verify & Monitor Concurrent Meetings

Run `cardea doctor` to verify all receptionists, voices, and keys:

```bash
cardea doctor
```

Start the service and open the Operator UI (`apps/operator-ui`) to monitor simultaneous `in_meeting` sessions, live transcripts, and operator takeover controls across all receptionists.
