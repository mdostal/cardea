-- D50 (d4-meeting-defaults): new receptionists default meetings.auto_join to 'anyone',
-- so any existing stored settings document without an explicit auto_join value records
-- 'trusted_organisers' here so its behaviour does not change under it.

update settings
set document = case
  when json_type(document, '$.meetings') is null
    then json_set(document, '$.meetings', json_object('auto_join', 'trusted_organisers'))
  else json_set(document, '$.meetings.auto_join', 'trusted_organisers')
end
where singleton = 1
  and json_valid(document)
  and json_extract(document, '$.meetings.auto_join') is null;
