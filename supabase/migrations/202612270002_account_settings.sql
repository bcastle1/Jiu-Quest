begin;

-- A logout, lockout, password reset or archive removes the session and its
-- challenge together. The API supplies a digest, never the verification code.
create table if not exists jq.email_changes (
  user_id uuid primary key references jq.players(user_id) on delete cascade,
  token_hash text not null references jq.sessions(token_hash) on delete cascade,
  destination text not null,
  code_hash text check (code_hash ~ '^[0-9a-f]{64}$'),
  failed_attempts smallint not null default 0 check (failed_attempts between 0 and 4),
  expires_at timestamptz not null
);
create index if not exists jq_email_changes_token on jq.email_changes(token_hash);
revoke all on jq.email_changes from public, anon, authenticated, service_role;
alter table jq.email_changes enable row level security;

-- Auth owns the address change. Reset public consent in that same transaction,
-- even if another profile request ran while the API was waiting for Auth.
create or replace function jq.email_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  keep_session text;
begin
  update jq.players set visibility = 'hidden' where user_id = new.id and visibility = 'email';
  select token_hash into keep_session from jq.email_changes
    where user_id = new.id and destination = lower(new.email) and code_hash is null
      and expires_at > clock_timestamp();
  delete from jq.sessions where user_id = new.id and token_hash is distinct from keep_session;
  delete from jq.email_changes where user_id = new.id;
  return new;
end;
$$;
revoke all on function jq.email_changed() from public, anon, authenticated, service_role;
drop trigger if exists jq_email_changed on auth.users;
create trigger jq_email_changed after update of email on auth.users for each row
  when (old.email is distinct from new.email) execute function jq.email_changed();

create or replace function public.jq_account(action text, payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  session_hash text := payload->>'hash';
  owner_id uuid;
  current_address text;
  target_address text := lower(btrim(payload->>'email'));
  challenge jq.email_changes%rowtype;
  result jsonb;
  created timestamptz;
begin
  if action in ('email-start', 'email-confirm', 'delete-account', 'profile') then
    -- Use the same lock order as archive and deletion. Recheck the session
    -- after waiting so a concurrent logout or password change wins.
    select u.id, u.email into owner_id, current_address from auth.users u
      where u.id = (select s.user_id from jq.sessions s where s.token_hash = session_hash)
        and u.email is not null and u.deleted_at is null and u.email_confirmed_at is not null
        and (u.raw_app_meta_data->>'must_change_password') is distinct from 'true'
      for update;
    if not found then return '{"denied":true}'; end if;
    perform 1 from jq.players where user_id = owner_id and not locked and not archived for update;
    if not found then return '{"denied":true}'; end if;
    perform 1 from jq.sessions where user_id = owner_id and token_hash = session_hash
      and expires_at > clock_timestamp() for update;
    if not found then return '{"denied":true}'; end if;
    if action in ('email-start', 'delete-account') and payload->>'id' is distinct from owner_id::text then
      return '{"denied":true}';
    end if;

    select * into challenge from jq.email_changes where user_id = owner_id for update;
    if challenge.expires_at <= clock_timestamp() then
      delete from jq.email_changes where user_id = owner_id;
      challenge := null;
    end if;
    -- A consumed code holds the slot while the service calls Auth. If the
    -- network request fails, a new challenge can replace it after one minute.
    if challenge.user_id is not null and challenge.code_hash is null then
      if action = 'email-confirm' then return '{"invalid":true}'; end if;
      if action = 'email-start' then return '{"send":false}'; end if;
      if action = 'profile' then return '{"conflict":true}'; end if;
      return '{"denied":true}';
    end if;

    if action = 'delete-account' then
      if payload->>'confirm' is distinct from 'DELETE' then return '{"denied":true}'; end if;
      delete from auth.users where id = owner_id;
      if not found then return '{"denied":true}'; end if;
      return '{"deleted":true}';
    end if;

    if action = 'email-start' then
      delete from jq.email_changes where user_id = owner_id;
      if (payload->>'codeHash' ~ '^[0-9a-f]{64}$') is not true
         or (target_address ~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$') is not true
         or length(target_address) > 254 or target_address like '%@players.jiuquest.invalid'
         or exists (select from auth.users where lower(email) = target_address and deleted_at is null)
        then return '{"send":false}';
      end if;
      insert into jq.email_changes(user_id, token_hash, destination, code_hash, expires_at)
        values (owner_id, session_hash, target_address, payload->>'codeHash', clock_timestamp() + interval '10 minutes');
      return '{"send":true}';
    end if;

    if action = 'email-confirm' then
      if challenge.token_hash is distinct from session_hash then return '{"invalid":true}'; end if;
      if challenge.code_hash is distinct from payload->>'codeHash' then
        if challenge.failed_attempts >= 4 then
          delete from jq.email_changes where user_id = owner_id;
        else
          update jq.email_changes set failed_attempts = failed_attempts + 1 where user_id = owner_id;
        end if;
        return '{"invalid":true}';
      end if;
      if exists (select from auth.users where lower(email) = challenge.destination and deleted_at is null) then
        delete from jq.email_changes where user_id = owner_id;
        return '{"invalid":true}';
      end if;
      update jq.email_changes set code_hash = null, expires_at = clock_timestamp() + interval '1 minute'
        where user_id = owner_id;
      delete from jq.sessions where user_id = owner_id and token_hash <> session_hash;
      update jq.players set visibility = 'hidden' where user_id = owner_id and visibility = 'email';
      return jsonb_build_object('id', owner_id, 'email', challenge.destination);
    end if;

    -- Consent applies to the address the player saw when saving this profile.
    if payload->>'visibility' = 'email' and payload->>'previousEmail' is distinct from current_address then
      return '{"conflict":true}';
    end if;
  end if;

  result := public.jq_game(action, payload);
  if action in ('login', 'session', 'profile') and result ? 'user' then
    select created_at into created from auth.users where id = (result#>>'{user,id}')::uuid;
    result := jsonb_set(result, '{user}', (result->'user') || jsonb_build_object('createdAt', created));
  end if;
  return result;
end;
$$;
revoke all on function public.jq_account(text, jsonb) from public, anon, authenticated;
grant execute on function public.jq_account(text, jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
