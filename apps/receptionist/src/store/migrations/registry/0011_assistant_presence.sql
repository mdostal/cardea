-- An assistant's own voice and meeting name (PANT-3338, D108): what callers hear and what a meeting shows,
-- the same on every role it holds. Its look is the character it wears (character_of).
-- voice_json: provider, model, voice and speaking style, in the character voice format; null keeps the
-- worn character's voice, or the role's speech settings when it wears none.
-- meeting_name: the name a meeting shows, as written; null shows its name followed by "(AI assistant)".
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table assistants add column voice_json text;
alter table assistants add column meeting_name text;
