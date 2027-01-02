-- PANT-4920: a first message the shared contact check holds back waits until `not_before`: the date it gave, or a
-- later look when it had none or could not be asked. Until then the person is not asked about again.
-- Forward-only: never edit this file after it ships; add the next number instead.
alter table dispatch_items add column not_before text;
