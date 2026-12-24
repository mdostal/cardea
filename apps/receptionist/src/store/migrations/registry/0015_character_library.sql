-- The character an assistant wears, by its id in the install's character library (PANT-3378, D65, D108):
-- `default` or `chr_` and 16 hex digits, a directory under `<home>/characters/`. It replaces character_of,
-- which named a receptionist whose own character the assistant wore; the character library migration
-- (src/character/library-migration.ts) reads character_of once, sets character, and clears character_of.
-- After that an assistant with character_of set refuses to load.
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table assistants add column character text;
