-- Passage vectors for search by meaning in `recall` (m6-embeddings).
-- Keyed on contact and conversation (`call_id`), with the model id that produced each vector so a
-- model change makes older vectors unusable until re-embedded in the background.
-- Vectors are personal data like the transcript: erased and swept in the same transaction.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table conversation_vectors (
  call_id text not null references calls (id) on delete cascade,
  passage_idx integer not null,
  contact_id text not null,
  day text not null,
  model text not null,
  passage text not null,
  vector blob not null,
  primary key (call_id, passage_idx)
) strict;

create index conversation_vectors_contact_model
  on conversation_vectors (contact_id, model);
