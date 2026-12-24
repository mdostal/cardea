-- Only the checked topic names from this invitation, never the description.
alter table meetings add column agenda text;
