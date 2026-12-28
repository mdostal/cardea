-- How a meeting's assistant was set (PANT-3387, D108): `requested` when the operator named it
-- (`meetings.assistant`), `mix` when a mixed role picked it by weight as the meeting was booked, `returning`
-- when it is the assistant the person who booked met before. The meeting's call records the same value.
-- Numbered 0058 to leave 0057 to the meeting cover in flight.
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table meeting_assistants add column assistant_from text not null default 'requested'
  check (assistant_from in ('requested', 'mix', 'returning'));
