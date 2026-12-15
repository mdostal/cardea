-- D58. Public ids are unique within the writing receptionist only.
create table install_knowledge (
  owner text not null references receptionists(id) on delete cascade,
  level text not null check (level = 'public'),
  id text not null,
  kind text not null,
  title text not null,
  body text not null,
  updated_at text not null,
  primary key(owner, id)
) strict;
