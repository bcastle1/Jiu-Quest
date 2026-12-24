-- Only the JiuQuest account service can call the RPC. Supabase Auth owns
-- credentials, email confirmation and the temporary-password flag.
begin;

create schema jq;
revoke all on schema jq from public, anon, authenticated, service_role;

create table jq.settings (
  singleton boolean primary key default true check (singleton),
  attempt_limit integer not null default 10 check (attempt_limit between 1 and 100)
);
insert into jq.settings default values;

create table jq.players (
  user_id uuid primary key references auth.users(id) on delete cascade,
  failed_attempts integer not null default 0,
  locked boolean not null default false,
  version bigint not null default 0,
  progress jsonb check (jsonb_typeof(progress) = 'object')
);

create table jq.sessions (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid not null references jq.players(user_id) on delete cascade,
  expires_at timestamptz not null default (now() + interval '12 hours')
);
create index on jq.sessions (user_id);
create index on jq.sessions (expires_at);

create table jq.rate_limits (
  bucket text primary key check (bucket ~ '^[0-9a-f]{64}$'),
  hits integer not null,
  expires_at timestamptz not null
);
create index on jq.rate_limits (expires_at);

revoke all on all tables in schema jq from public, anon, authenticated, service_role;
alter table jq.settings enable row level security;
alter table jq.players enable row level security;
alter table jq.sessions enable row level security;
alter table jq.rate_limits enable row level security;

create function public.jq_player(action text, payload jsonb)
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
  v_confirmed boolean;
  v_change boolean;
  v_limit integer;
  v_seconds integer;
  v_page integer;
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
    with matching as (
      select u.id, u.email, u.created_at as "createdAt",
             coalesce(p.failed_attempts, 0) as "failedAttempts",
             coalesce(p.locked, false) as locked,
             u.email_confirmed_at is not null as confirmed
        from auth.users u left join jq.players p on p.user_id = u.id
       where u.deleted_at is null and u.email is not null
         and strpos(lower(u.email), lower(btrim(coalesce(payload->>'search', '')))) > 0
    ), page as (
      select * from matching order by "createdAt" desc, id
       limit 25 offset (v_page - 1)::bigint * 25
    )
    select jsonb_build_object(
      'players', coalesce((select jsonb_agg(page order by "createdAt" desc, id) from page), '[]'::jsonb),
      'total', (select count(*) from matching),
      'limit', (select attempt_limit from jq.settings)
    ) into v_result;
    return v_result;
  end if;

  if action in ('admin-reset', 'admin-unlock', 'password-reset') then
    select u.id, u.email into v_id, v_email from auth.users u
     where u.id = (payload->>'id')::uuid and u.deleted_at is null and u.email is not null;
    if not found then return '{"missing":true}'::jsonb; end if;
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
     where lower(u.email) = lower(btrim(payload->>'email')) and u.deleted_at is null;
    if not found then return '{"denied":true}'::jsonb; end if;

    -- Serialize attempts for this user, including concurrent first logins.
    insert into jq.players (user_id) values (v_id) on conflict do nothing;
    select locked into v_locked from jq.players where user_id = v_id for update;
    if v_locked then return '{"denied":true}'::jsonb; end if;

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
      -- Lock before checking the token again so a concurrent reset, lockout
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
     where s.token_hash = v_hash and s.expires_at > now() and not p.locked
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
