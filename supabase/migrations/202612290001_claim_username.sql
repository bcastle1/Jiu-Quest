-- Only the account service can complete a verified email login. A failed or
-- stale roster save must leave the username available for a retry.
begin;
create or replace function public.jq_claim_username(payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid;
  address text;
  player jq.players%rowtype;
  claimed jsonb;
  saved jsonb;
begin
  -- Follow the lock order in jq_account. Its profile operation rechecks the
  -- session, credential flags, archive status and any pending email change.
  select u.id, u.email into owner_id, address from auth.users u
    where u.id = (select user_id from jq.sessions where token_hash = payload->>'hash')
      and u.deleted_at is null and u.email_confirmed_at is not null
      and u.email not like '%@players.jiuquest.invalid' for update;
  if not found or owner_id::text is distinct from payload->>'id' then
    return '{"denied":true}';
  end if;
  select * into player from jq.players where user_id = owner_id for update;
  if not found or player.username is not null or nullif(payload->>'username', '') is null
     or player.version::text is distinct from payload->>'version'
     or player.visibility is distinct from payload->>'visibility'
     or (player.progress is not null) is distinct from (payload ? 'progress') then
    return '{"conflict":true}';
  end if;
  claimed := public.jq_account('profile', jsonb_build_object(
    'hash', payload->>'hash', 'previous', '', 'username', payload->>'username',
    'visibility', player.visibility, 'previousEmail', address, 'confirmEmail', false));
  if not (claimed ? 'user') then return claimed; end if;
  if player.progress is null then
    return claimed || jsonb_build_object('version', player.version);
  end if;
  saved := public.jq_account('save', payload);
  if not (saved ? 'version') then
    raise exception using errcode = 'JQ001', message = 'Could not save the renamed fighter';
  end if;
  return claimed || saved;
exception when sqlstate 'JQ001' then
  -- The exception rolls the profile write back before returning the conflict.
  return '{"conflict":true}';
end;
$$;
revoke all on function public.jq_claim_username(jsonb) from public, anon, authenticated;
grant execute on function public.jq_claim_username(jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
