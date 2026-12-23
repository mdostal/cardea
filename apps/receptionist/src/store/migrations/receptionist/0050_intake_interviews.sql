-- Setup interviews (PANT-3289, D105): what somebody said they want from their receptionists, kept as a
-- checklist so that a dropped call goes on where it stopped. Nothing here is a setting: it is a draft a
-- person reads. `checklist` holds the interviewee's own words with passwords and codes taken out;
-- `contact_ids` names who was interviewed, so that erasing a person erases their interviews.
create table intake_interviews (
  name text primary key check (length(name) between 1 and 40),
  state text not null check (state in ('open', 'finished')),
  created_at text not null,
  updated_at text not null,
  sessions integer not null check (sessions >= 1),
  contact_ids text not null check (json_valid(contact_ids)),
  checklist text not null check (json_valid(checklist))
) strict;
