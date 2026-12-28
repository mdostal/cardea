-- The checked list of the Knowledge screen (PANT-3520): what was found on the company's website, in a file or in
-- pasted text, or written by hand, until a person approved it. No conversation reads these tables: what callers may
-- hear is the knowledge entry an approval writes (`entry_id`).
--   knowledge_reads  one row per reading of a site; `beat_at` moves while it goes on, so a reading that ended with
--                    its process is told from one that still runs. `address` never holds a query.
--   knowledge_pages  the pages of a reading, in order, with what became of each.
--   knowledge_facts  one fact. `found_*` is what the source said, which a later reading compares with; `title` and
--                    `body` are what the person sees and may have changed (`edited`). `replaces` is the fact a
--                    changed one would take the place of. `use` is `say` for what callers may hear; `never_say` and
--                    `put_through` only tell the receptionists how to act and never come from a page. Ids are never used twice, so keeping a fact
--                    by its id keeps the text that was shown.
-- Forward-only: never edit this file after it ships; add the next number instead.
create table knowledge_reads (
  id integer primary key autoincrement,
  address text not null,
  state text not null check (state in ('reading', 'done', 'stopped', 'too_slow', 'failed')),
  reason text,
  stop_asked integer not null default 0 check (stop_asked in (0, 1)),
  left_out integer not null default 0,
  started_at text not null,
  beat_at text not null,
  ended_at text
) strict;

create table knowledge_pages (
  read_id integer not null references knowledge_reads (id) on delete cascade,
  number integer not null,
  url text not null,
  state text not null check (state in ('read', 'empty', 'not_allowed', 'not_read')),
  facts integer not null default 0,
  primary key (read_id, number)
) strict;

create table knowledge_facts (
  id integer primary key autoincrement,
  grp text not null check (grp in ('company', 'services', 'prices', 'questions', 'contact', 'people', 'policies')),
  kind text not null check (kind in ('faq', 'offer', 'info')),
  use text not null default 'say' check (use in ('say', 'never_say', 'put_through')),
  title text not null,
  body text not null,
  origin text not null check (origin in ('site', 'file', 'text', 'hand', 'talk')),
  source text,
  line integer,
  quote text,
  found_grp text,
  found_title text,
  found_body text,
  state text not null check (state in ('open', 'kept', 'dropped', 'shared')),
  edited integer not null default 0 check (edited in (0, 1)),
  change text not null default 'new' check (change in ('new', 'changed')),
  gone integer not null default 0 check (gone in (0, 1)),
  replaces integer,
  entry_id text,
  shared_title text,
  shared_body text,
  created_at text not null,
  changed_at text not null
) strict;
create index knowledge_facts_state on knowledge_facts (state);
create index knowledge_facts_source on knowledge_facts (source, found_title);

-- What the website shows of the company's look, offered to a person apart from the facts. A kept one is only
-- remembered: nothing on a screen changes by it. `image` is the logo as a data address, checked by its bytes.
create table knowledge_looks (
  id integer primary key autoincrement,
  field text not null check (field in ('name', 'logo', 'colour', 'link')),
  value text not null,
  image text,
  state text not null default 'open' check (state in ('open', 'kept', 'dropped')),
  unique (field, value)
) strict;
