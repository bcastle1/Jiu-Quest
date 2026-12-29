-- Browser-reported play, independent of saves, imports and leaderboard scores.
-- Only the account service calls this RPC. It verifies Admin before admin-* actions.
begin;

create table if not exists jq.play_events (
  event_id uuid primary key,
  recorded_at timestamptz not null default clock_timestamp(),
  user_id uuid references jq.players(user_id) on delete cascade,
  guest_id uuid,
  test boolean not null,
  kind text not null,
  result text,
  mode text check (mode ~ '^[A-Za-z0-9_.-]{1,32}$'),
  technique text check (technique ~ '^[A-Za-z0-9_.-]{1,80}$'),
  build text not null check (build ~ '^([a-f0-9]{40}|development|unknown)$'),
  country text check (country ~ '^[A-Z]{2}$'),
  region text check (country is not null and region ~ '^[A-Z0-9]{1,3}$' or region is null),
  check (num_nonnulls(user_id, guest_id) = 1),
  check (case kind
    when 'match_start' then result is null
    when 'match_complete' then result is not null and result in ('win', 'loss')
    when 'training_complete' then result is not null and result in ('pass', 'fail')
    else false end)
);

create index if not exists jq_play_recent on jq.play_events (recorded_at desc, event_id desc);
create index if not exists jq_play_account on jq.play_events (user_id, recorded_at) where user_id is not null;
create index if not exists jq_play_guest on jq.play_events (guest_id, recorded_at) where guest_id is not null;

-- Account classification is adjustable for retained history. An explicit event
-- test flag always wins, even when a player account also plays normally.
create table if not exists jq.play_flags (
  user_id uuid primary key references auth.users(id) on delete cascade,
  internal boolean not null
);
alter table jq.play_events enable row level security;
alter table jq.play_flags enable row level security;

-- Resolve the current handle and actual registration time without duplicating
-- account data in events. This also covers accounts that have never played.
create or replace view jq.play_accounts as
  select u.id, u.created_at, p.username,
         coalesce(f.internal, lower(u.email) like '%@brocotech.ai', false) as internal
    from auth.users u
    left join jq.players p on p.user_id = u.id
    left join jq.play_flags f on f.user_id = u.id
   where u.deleted_at is null;

revoke all on jq.play_events, jq.play_flags, jq.play_accounts from public, anon, authenticated, service_role;

create or replace function public.jq_play_activity(action text, payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_guest uuid;
  v_company boolean;
  v_result jsonb;
  v_page integer;
  v_days integer;
  v_audience text;
  v_identity text;
  v_location text;
  v_activity text;
  v_cutoff timestamptz := statement_timestamp() - interval '365 days';
begin
  if action = 'play-event' then
    -- Never downgrade an invalid or expired session to a guest. The server
    -- supplies the token digest and the edge location. No IP or token is kept.
    if payload ? 'hash' then
      if payload ? 'guestId' then return '{"denied":true}'; end if;
      select s.user_id, lower(u.email) like '%@brocotech.ai' into v_id, v_company
        from jq.sessions s
        join jq.players p on p.user_id = s.user_id
        join auth.users u on u.id = p.user_id
       where s.token_hash = payload->>'hash' and s.expires_at > clock_timestamp()
         and not p.locked and not p.archived and u.deleted_at is null
         and u.email_confirmed_at is not null
         and u.raw_app_meta_data->>'must_change_password' is distinct from 'true';
      if not found then return '{"denied":true}'; end if;

      -- Preserve the company default if the address later changes. Explicit
      -- admin decisions take precedence in either direction.
      if v_company then
        insert into jq.play_flags(user_id, internal) values (v_id, true) on conflict do nothing;
      end if;
    else
      v_guest := (payload->>'guestId')::uuid;
      if v_guest is null then return '{"denied":true}'; end if;
    end if;

    delete from jq.play_events where recorded_at < v_cutoff;
    insert into jq.play_events(event_id, user_id, guest_id, test, kind, result, mode, technique, build, country, region)
      values ((payload->>'eventId')::uuid, v_id, v_guest, (payload->>'test')::boolean,
              payload->>'kind', payload->>'result', payload->>'mode', payload->>'technique',
              payload->>'build', payload->>'country', payload->>'region')
      on conflict (event_id) do nothing;
    return '{"ok":true}';
  end if;

  if action = 'admin-play-classify' then
    if jsonb_typeof(payload->'internal') is distinct from 'boolean' then return '{"denied":true}'; end if;
    insert into jq.play_flags(user_id, internal)
      select u.id, (payload->>'internal')::boolean from auth.users u
       where u.id = (payload->>'id')::uuid and u.deleted_at is null
      on conflict (user_id) do update set internal = excluded.internal;
    if not found then return '{"denied":true}'; end if;
    return '{"ok":true}';
  end if;

  if action = 'admin-play-flags' then
    if jsonb_typeof(payload->'ids') is distinct from 'array' or jsonb_array_length(payload->'ids') > 25 then
      raise exception 'Invalid account page' using errcode = '22023';
    end if;
    select jsonb_build_object('flags', coalesce(jsonb_agg(jsonb_build_object(
      'id', a.id, 'internal', a.internal) order by a.id), '[]'::jsonb)) into v_result
      from jq.play_accounts a
     where a.id in (select value::uuid from jsonb_array_elements_text(payload->'ids'));
    return v_result;
  end if;

  if action = 'admin-play-history' then
    v_page := coalesce((payload->>'page')::integer, 1);
    v_days := coalesce((payload->>'days')::integer, 30);
    v_identity := coalesce(payload->>'identity', 'all');
    v_audience := coalesce(payload->>'audience', 'players');
    v_location := coalesce(payload->>'location', 'all');
    v_activity := coalesce(payload->>'activity', 'all');
    v_id := (payload->>'userId')::uuid;
    if v_page < 1 or v_days not in (1,7,30,90,365)
      or v_location not in ('all','utah','outside-utah','unknown')
      or v_activity not in ('all','matches','training')
      or v_identity not in ('all','account','guest') or v_audience not in ('players','tests','all') then
      raise exception 'Invalid activity filter' using errcode = '22023';
    end if;

    -- Apply every filter before counting or paging. Firsts
    -- use all retained events for the same identity and effective test status.
    with matching as (
      select e.*, a.username, a.created_at as registered_at, a.internal as account_internal,
             e.test or coalesce(a.internal, false) as internal
        from jq.play_events e left join jq.play_accounts a on a.id = e.user_id
       where e.recorded_at >= statement_timestamp() - make_interval(days => v_days)
         and (e.user_id is null or a.id is not null)
         and (v_id is null or e.user_id = v_id)
         and (v_identity = 'all' or (v_identity = 'guest') = (e.guest_id is not null))
         and (v_audience = 'all' or (v_audience = 'tests') = (e.test or coalesce(a.internal, false)))
         and (v_activity = 'all' or (v_activity = 'matches' and e.kind = 'match_complete')
           or (v_activity = 'training' and e.kind = 'training_complete' and e.result = 'pass'))
         -- Missing data cannot substantiate a location outside Utah.
         and (v_location = 'all' or v_location = case
           when e.country is null or e.country = 'XX' or (e.country = 'US' and e.region is null) then 'unknown'
           when e.country = 'US' and e.region = 'UT' then 'utah'
           else 'outside-utah' end)
    ), page as (
      select * from matching order by recorded_at desc, event_id desc
       limit 25 offset (v_page - 1)::bigint * 25
    ), history as (
      select p.*, firsts.first_match, firsts.first_training
        from page p
        cross join lateral (
          select min(h.recorded_at) filter (where h.kind = 'match_complete') as first_match,
                 min(h.recorded_at) filter (where h.kind = 'training_complete' and h.result = 'pass') as first_training
            from jq.play_events h
           where h.recorded_at >= v_cutoff and (h.user_id = p.user_id or h.guest_id = p.guest_id)
             and (h.test or coalesce(p.account_internal, false)) = p.internal
        ) firsts
    )
    select jsonb_build_object(
      'total', count(*),
      'summary', jsonb_build_object('accounts', count(distinct user_id), 'guests', count(distinct guest_id),
          'matches', count(*) filter (where kind = 'match_complete'),
          'training', count(*) filter (where kind = 'training_complete' and result = 'pass')),
      'events', coalesce((select jsonb_agg(jsonb_build_object(
          'eventId', event_id, 'at', recorded_at, 'userId', user_id, 'username', username, 'guestId', guest_id,
          'registeredAt', registered_at, 'firstMatchAt', first_match, 'firstTrainingAt', first_training,
          'internal', internal, 'accountInternal', account_internal, 'kind', kind, 'result', result, 'mode', mode,
          'technique', technique, 'build', build, 'country', country, 'region', region)
          order by recorded_at desc, event_id desc) from history), '[]'::jsonb))
      into v_result from matching;
    return v_result;
  end if;
  raise exception 'Unknown activity action' using errcode = '22023';
end;
$$;

revoke all on function public.jq_play_activity(text, jsonb) from public, anon, authenticated;
grant execute on function public.jq_play_activity(text, jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
