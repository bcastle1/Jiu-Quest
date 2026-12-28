-- A single space between parts of a name counts toward the 24-character limit.
-- Keep the existing unique index on lower(username) and all existing Auth addresses.
begin;
alter table jq.players
  drop constraint players_username_check,
  add constraint players_username_check check (
    username ~ '^[A-Za-z0-9][A-Za-z0-9_ -]{1,22}[A-Za-z0-9_-]$' and strpos(username, '  ') = 0
  );

-- Only the private Auth address uses dots. Preserve the supplied casing when
-- the server's metadata matches the decoded name.
create or replace function jq.register_username() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  handle text := replace(split_part(new.email, '@', 1), '.', ' ');
begin
  -- Auth can attach app metadata just after inserting the user. Accept that
  -- initial update only. Later password changes must not undo a rename.
  if tg_op = 'UPDATE' then
    if old.raw_app_meta_data->>'username' is null and lower(new.raw_app_meta_data->>'username') = handle
       and old.email = new.email then
      update jq.players set username = new.raw_app_meta_data->>'username',
        visibility = case when new.raw_app_meta_data->>'must_change_password' = 'true' then 'hidden' else visibility end
        where user_id = new.id and username = handle and version = 0;
    end if;
    return new;
  end if;
  insert into jq.players(user_id, username, visibility)
  values (new.id, case when lower(new.raw_app_meta_data->>'username') = handle
    then new.raw_app_meta_data->>'username' else handle end,
    case when new.raw_app_meta_data->>'must_change_password' = 'true' then 'hidden' else 'username' end);
  return new;
end;
$$;
revoke all on function jq.register_username() from public, anon, authenticated, service_role;
drop trigger jq_register_username on auth.users;
create trigger jq_register_username after insert or update of raw_app_meta_data on auth.users for each row
  when (new.email ~ '^[a-z0-9][a-z0-9_.-]{1,22}[a-z0-9_-]@players[.]jiuquest[.]invalid$'
        and strpos(new.email, '..') = 0)
  execute function jq.register_username();
commit;
