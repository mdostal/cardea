-- How each assistant's face is drawn on the Talk page and the meeting camera (PANT-3429): its still picture,
-- its layered 2D art or its 3D model. One row per assistant slug, derived assistants included; no row draws the
-- picture. A choice the worn character has no files for falls back when drawn (3D to 2D to the picture).
-- Forward-only: never edit this file after it ships; add the next number instead.

create table assistant_faces (
  slug text primary key,
  face text not null check (face in ('picture', '2d', '3d')),
  updated_at integer not null
) strict;

-- Before this, a character with a 3D model was always drawn in 3D, and one with layered 2D art in 2D. An install
-- that already has receptionists keeps that: the next registry open writes 3d or 2d for each such assistant, then
-- drops this marker. A new install has none, so its assistants start on the picture.
insert into meta (key, value) select 'assistant_faces_seed', 'pending' where exists (select 1 from receptionists);
