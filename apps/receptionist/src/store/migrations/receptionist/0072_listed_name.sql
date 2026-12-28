-- PANT-3641: the name the calling number is listed under (CNAM), as the carrier sent it on a signature-checked
-- callback for a number whose name lookup is on. Outside text: shown to the operator as "listed as", never proof
-- of who called. Null when the lookup was off, found nothing, or the call was written before this was kept.
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table calls add column listed_name text;
