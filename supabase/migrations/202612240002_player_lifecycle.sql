-- Keep archived player data for restoration. The Auth identity, progress and
-- all JiuQuest sessions share a lifecycle through the existing foreign keys.
begin;

alter table jq.players add column if not exists archived boolean not null default false;

create or replace function public.jq_player(action text, payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_email text;
  v_hash text := lower(payload->>'hash');
  v_locked boolean;
  v_archived boolean;
  v_confirmed boolean;
  v_change boolean;
  v_limit integer;
  v_seconds integer;
  v_page integer;
  v_search text;
  v_version bigint;
  v_progress jsonb;
  v_result jsonb;
begin
  if action = 'rate' then
    v_limit := (payload->>'max')::integer;
    v_seconds := (payload->>'seconds')::integer;
    if (v_limit between 1 and 200 and v_seconds between 1 and 3600) is not true then
      raise exception 'Invalid rate limit' using errcode = '22023';
    end if;
    delete from jq.rate_limits where expires_at <= now();
    delete from jq.sessions where expires_at <= now();
    insert into jq.rate_limits as r (bucket, hits, expires_at)
      values (lower(payload->>'key'), 1, now() + make_interval(secs => v_seconds))
      on conflict (bucket) do update set hits = least(r.hits + 1, 201)
      returning jsonb_build_object('limited', hits > v_limit) into v_result;
    return v_result;
  end if;

  if action = 'admin-limit' then
    v_limit := (payload->>'limit')::integer;
    if (v_limit between 1 and 100) is not true then
      raise exception 'Invalid login limit' using errcode = '22023';
    end if;
    update jq.settings set attempt_limit = v_limit;
    return jsonb_build_object('limit', v_limit);
  end if;

  if action = 'admin-list' then
    v_page := greatest(1, (payload->>'page')::integer);
    v_search := lower(btrim(coalesce(payload->>'search', '')));
    -- Invitation checks use the first page, so keep an exact match ahead
    -- of even a full page of newer addresses containing the same text.
    with matching as (
      select u.id, u.email, u.created_at as "createdAt",
             coalesce(p.failed_attempts, 0) as "failedAttempts",
             coalesce(p.locked, false) as locked,
             coalesce(p.archived, false) as archived,
             u.email_confirmed_at is not null as confirmed
        from auth.users u left join jq.players p on p.user_id = u.id
       where u.deleted_at is null and u.email is not null
         and strpos(lower(u.email), v_search) > 0
    ), page as (
      select * from matching
       order by (v_search <> '' and lower(email) = v_search) desc, "createdAt" desc, id
       limit 25 offset (v_page - 1)::bigint * 25
    )
    select jsonb_build_object(
      'players', coalesce((select jsonb_agg(page order by
        (v_search <> '' and lower(email) = v_search) desc, "createdAt" desc, id) from page), '[]'::jsonb),
      'total', (select count(*) from matching),
      'limit', (select attempt_limit from jq.settings)
    ) into v_result;
    return v_result;
  end if;

  if action in ('admin-archive', 'admin-restore', 'admin-delete',
                'admin-reset', 'admin-unlock', 'password-reset') then
    -- Always lock the identity first. Even a pending invitation may have
    -- no player row yet, and a first login can arrive during an archive.
    select u.id, u.email into v_id, v_email from auth.users u
     where u.id = (payload->>'id')::uuid and u.deleted_at is null and u.email is not null
       for update;
    if not found then return '{"missing":true}'::jsonb; end if;

    if action = 'admin-archive' then
      insert into jq.players (user_id, archived) values (v_id, true)
        on conflict (user_id) do update set archived = true;
      delete from jq.sessions where user_id = v_id;
      return '{"ok":true}'::jsonb;
    end if;
    if action = 'admin-restore' then
      update jq.players set archived = false where user_id = v_id and archived;
      return '{"ok":true}'::jsonb;
    end if;

    select archived into v_archived from jq.players where user_id = v_id for update;
    if action = 'admin-delete' then
      if v_archived is not true or payload->'confirm' is distinct from to_jsonb(v_email) then
        return '{"denied":true}'::jsonb;
      end if;
      -- The locked ID and exact current identity must both match. The FK
      -- cascade removes only this player's progress and sessions.
      delete from auth.users where id = v_id;
      if not found then return '{"denied":true}'::jsonb; end if;
      return '{"ok":true}'::jsonb;
    end if;
    if v_archived then return '{"denied":true}'::jsonb; end if;
    -- Requesting a reset link alone must not unlock the account.
    if action = 'admin-reset' then return jsonb_build_object('email', v_email); end if;
    update jq.players set failed_attempts = 0, locked = false where user_id = v_id;
    if action = 'password-reset' then delete from jq.sessions where user_id = v_id; end if;
    return '{"ok":true}'::jsonb;
  end if;

  if action = 'logout' then
    delete from jq.sessions where token_hash = v_hash;
    return '{"ok":true}'::jsonb;
  end if;

  if action = 'login' then
    select u.id, u.email_confirmed_at is not null into v_id, v_confirmed
      from auth.users u
     where lower(u.email) = lower(btrim(payload->>'email')) and u.deleted_at is null
       for key share;
    if not found then return '{"denied":true}'::jsonb; end if;

    -- Serialize attempts for this user, including concurrent first logins.
    insert into jq.players (user_id) values (v_id) on conflict do nothing;
    select locked, archived into v_locked, v_archived from jq.players where user_id = v_id for update;
    if v_locked or v_archived then return '{"denied":true}'::jsonb; end if;

    if payload->'valid' is distinct from 'true'::jsonb
       or payload->>'id' is distinct from v_id::text or not v_confirmed then
      update jq.players
         set failed_attempts = failed_attempts + 1,
             locked = failed_attempts + 1 >= (select attempt_limit from jq.settings)
       where user_id = v_id returning locked into v_locked;
      if v_locked then delete from jq.sessions where user_id = v_id; end if;
      return '{"denied":true}'::jsonb;
    end if;
    if (v_hash ~ '^[0-9a-f]{64}$') is not true then return '{"denied":true}'::jsonb; end if;
    update jq.players set failed_attempts = 0 where user_id = v_id;
    insert into jq.sessions (token_hash, user_id) values (v_hash, v_id);
  end if;

  if action in ('login', 'session', 'save') then
    if action = 'save' then
      -- Lock before checking the token again so a concurrent archive, reset, lockout
      -- or progress write is observed before the version comparison.
      perform 1 from jq.players
       where user_id = (select user_id from jq.sessions where token_hash = v_hash)
       for update;
    end if;
    select p.user_id, u.email, coalesce(u.raw_app_meta_data->>'must_change_password' = 'true', false),
           p.version, p.progress
      into v_id, v_email, v_change, v_version, v_progress
      from jq.sessions s
      join jq.players p on p.user_id = s.user_id
      join auth.users u on u.id = p.user_id
     where s.token_hash = v_hash and s.expires_at > now() and not p.locked and not p.archived
       and u.deleted_at is null and u.email_confirmed_at is not null;
    if not found then return '{"denied":true}'::jsonb; end if;

    if action = 'save' then
      if v_change or jsonb_typeof(payload->'progress') is distinct from 'object' then
        return '{"denied":true}'::jsonb;
      end if;
      update jq.players set progress = payload->'progress', version = version + 1
       where user_id = v_id and version = (payload->>'version')::bigint
       returning version into v_version;
      if not found then return '{"conflict":true}'::jsonb; end if;
      return jsonb_build_object('version', v_version);
    end if;
    return jsonb_build_object(
      'user', jsonb_build_object('id', v_id, 'email', v_email, 'mustChangePassword', v_change),
      'progress', case when not v_change then v_progress end, 'version', v_version
    );
  end if;

  raise exception 'Unknown player action' using errcode = '22023';
end;
$$;

revoke all on function public.jq_player(text, jsonb) from public, anon, authenticated;
grant execute on function public.jq_player(text, jsonb) to service_role;

commit;
