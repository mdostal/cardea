-- Which of the receptionist's own numbers a call came in on (PANT-3521), for "last call" of each number. It is the
-- operator's number, never the caller's. Null on every other channel and on calls from before this.
-- Number 0069 is left to work in flight.
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table calls add column line text;

create index calls_line on calls (line, started_at) where line is not null;
