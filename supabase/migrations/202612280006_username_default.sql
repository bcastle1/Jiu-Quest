begin;
alter table jq.players alter column visibility set default 'username';

-- The old hidden default did not record whether the player selected it.
-- Replace its constraint once, so a later release cannot reset a saved opt-out.
do $migration$
begin
  if exists (select from pg_constraint where conrelid = 'jq.players'::regclass
             and conname = 'players_visibility_check') then
    alter table jq.players drop constraint players_visibility_check,
      add constraint players_visibility_choice_check
        check (visibility in ('username', 'hidden', 'email', 'review'));

    -- A missing username never exposes an email. Temporary accounts have
    -- not yet been able to edit a profile or join the rankings.
    update jq.players p set visibility = 'username' from auth.users u
      where p.user_id = u.id and p.visibility = 'hidden'
        and (p.username is null or u.raw_app_meta_data->>'must_change_password' = 'true');

    -- Self-service username registrations already defaulted to public.
    -- Leave their explicit opt-outs alone. Where the old default was hidden,
    -- request a choice without publishing anything until the player saves.
    update jq.players p set visibility = 'review' from auth.users u
      where p.user_id = u.id and p.visibility = 'hidden' and p.username is not null
        and (u.email not like '%@players.jiuquest.invalid'
          or u.raw_app_meta_data->>'username' is null);
  end if;
end;
$migration$;

-- Both self-service and admin-created usernames inherit the same default.
-- Delayed Auth metadata can restore capitalization but never change privacy.
create or replace function jq.register_username() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  handle text := replace(split_part(new.email, '@', 1), '.', ' ');
begin
  if tg_op = 'UPDATE' then
    if old.raw_app_meta_data->>'username' is null and lower(new.raw_app_meta_data->>'username') = handle
       and old.email = new.email then
      update jq.players set username = new.raw_app_meta_data->>'username'
        where user_id = new.id and username = handle and version = 0;
    end if;
    return new;
  end if;
  insert into jq.players(user_id, username)
  values (new.id, case when lower(new.raw_app_meta_data->>'username') = handle
    then new.raw_app_meta_data->>'username' else handle end);
  return new;
end;
$$;
revoke all on function jq.register_username() from public, anon, authenticated, service_role;
commit;
