# Google Meet listening (PANT-3266)

Use the existing remote receiver tap and caption queue. Test refusal before setup, mid-turn close, silence, delayed captions and local shutdown independently. Keep keys in Node and send receiver audio with an empty vocabulary. Supplying the assistant or company name can cause Google to substitute it for a similar name the caller gives. Only final words enter the ordinary meeting conversation. The model and its rules still decide replies.

Choose captions by default in setup. Keep older voice runtime choices available. Read the setting on each join. Report fallback through meeting.state and the operator meeting bar. Compare the same questions in the same room with one listener at a time.

## Compare first sound in one meeting

Use a private, quiet test room with permission to send the recordings to your providers. Keep one visitor connected. On that visitor's Linux host, route its Meet microphone from the monitor of a dedicated virtual sink (here named questions) and its speaker to another (replies). Disable noise suppression, room sound and other playback. Trim trailing silence from the WAV files.

    node ../cardea-ops/scripts/compare-meet.mjs questions replies.monitor one.wav two.wav three.wav

At each prompt leave with the receptionist only, run `cardea settings set studio meetings.hearing captions` (substitute the requested mode and your slug), confirm at the terminal, then `cardea meetings join studio` with the same link. Wait for the opening to finish. The script repeats the recordings and prints timings side by side. Check the meeting bar for fallback and discard that column if it happened. Check answers separately. The timer includes local audio buffering and detects sound, not meaning. A pause longer than 1.8 seconds ends a reply.

The Google option in calendar setup copies the receptionist's Google model key into stt.google. Settings alone use the model key if no copy exists. Run calendar setup again after rotating a copied key. Google Cloud's [pricing table](https://cloud.google.com/model-garden/pricing) gives a reference estimate per audio minute. Check actual Gemini API rates and quotas for your account. A separate stream runs for each active receiver.
