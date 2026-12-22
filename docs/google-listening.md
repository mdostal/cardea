# Google Meet listening (PANT-3266)

Use the existing remote receiver tap and caption queue. Test refusal before setup, mid-turn close, silence, delayed captions and local shutdown independently. Keep keys in Node and send only receiver audio and two vocabulary hints to transcription. Only final words enter the ordinary meeting conversation. The model and its rules still decide replies.

Choose captions by default in setup. Keep older voice runtime choices available. Read the setting on each join. Report fallback through meeting.state and the operator meeting bar. Compare the same questions in the same room with one listener at a time.
