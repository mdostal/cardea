-- PANT-3747 (D157): an id for each phone line that says nothing of its number, so a stored call can name the line it
-- came in on. It stays the line's own when the number moves, is let go or is taken again.
-- Forward-only: never edit this file after it ships; add the next number instead.
alter table phone_lines add column line_id text;
update phone_lines set line_id = 'ln_' || lower(hex(randomblob(8)));
create unique index phone_lines_line_id on phone_lines (line_id);
-- A row written without one gets one, so every line has an id whoever adds it.
create trigger phone_lines_line_id after insert on phone_lines when new.line_id is null
begin
  update phone_lines set line_id = 'ln_' || lower(hex(randomblob(8))) where number = new.number;
end;
