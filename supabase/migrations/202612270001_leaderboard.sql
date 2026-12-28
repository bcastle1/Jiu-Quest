-- Keep authentication, public identity and competition data separate. A
-- rename never changes the Auth user, its recovery email or its foreign keys.
begin;
alter table jq.players
  add column if not exists username text check (username ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{2,23}$'),
  add column if not exists visibility text not null default 'hidden'
    check (visibility in ('hidden', 'username', 'email')),
  add column if not exists score_stats jsonb;
create unique index if not exists jq_unique_username on jq.players(lower(username));

-- Restrict the trigger to JiuQuest's private, non-deliverable aliases. The
-- unique index also protects simultaneous registrations and profile edits.
create or replace function jq.register_username() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into jq.players(user_id, username, visibility)
  values (new.id, case when lower(new.raw_app_meta_data->>'username') = split_part(new.email, '@', 1)
    then new.raw_app_meta_data->>'username' else split_part(new.email, '@', 1) end,
    case when new.raw_app_meta_data->>'must_change_password' = 'true' then 'hidden' else 'username' end);
  return new;
end;
$$;
revoke all on function jq.register_username() from public, anon, authenticated, service_role;
drop trigger if exists jq_register_username on auth.users;
create trigger jq_register_username after insert on auth.users for each row
  when (new.email ~ '^[a-z0-9][a-z0-9_-]{2,23}@players[.]jiuquest[.]invalid$')
  execute function jq.register_username();

-- Existing players have not yet opted into public username/email display.
insert into jq.players as p(user_id, username)
  select u.id, split_part(u.email, '@', 1) from auth.users u
   where u.deleted_at is null and u.email ~ '^[a-z0-9][a-z0-9_-]{2,23}@players[.]jiuquest[.]invalid$'
on conflict (user_id) do update set username = excluded.username where p.username is null;

create or replace function jq.standings(weights jsonb, session_hash text) returns jsonb
language sql stable set search_path = '' as $$
  with scores as (
    select u.id, u.created_at, p.score_stats as stats,
      case when p.visibility = 'username' then p.username
           when p.visibility = 'email' and u.email not like '%@players.jiuquest.invalid' then u.email
           else null end as display_name,
      coalesce((select sum((w.value)::bigint * (p.score_stats->>w.key)::bigint)
                from jsonb_each_text(weights) w), 0)::bigint as score
    from auth.users u left join jq.players p on p.user_id = u.id
    where u.email_confirmed_at is not null and u.deleted_at is null and u.email is not null
      and (u.raw_app_meta_data->>'must_change_password') is distinct from 'true'
      and p.archived is not true
  ), placed as (
    select *, row_number() over (order by score desc,
      coalesce((stats->>'win')::bigint, 0) desc, coalesce((stats->>'match')::bigint, 0) desc,
      created_at, id) as place from scores
  ), viewer as (
    select s.user_id from jq.sessions s join jq.players p on p.user_id = s.user_id
      where s.token_hash = session_hash and s.expires_at > now() and not p.locked and not p.archived
  ), visible as (
    select place, id = (select user_id from viewer) as mine,
      jsonb_build_object('place', place, 'score', score, 'name', display_name,
        'character', coalesce(stats->>'character', 'Gus'),
        'belt', case when stats->>'rank' = '4' then 'blue' else 'white' end,
        'stripes', coalesce((stats->>'rank')::integer % 4, 0),
        'matches', coalesce((stats->>'match')::bigint, 0),
        'wins', coalesce((stats->>'win')::bigint, 0)) as entry
    from placed where place <= 10 or id = (select user_id from viewer)
  )
  select jsonb_build_object('leaders', coalesce(jsonb_agg(entry order by place)
      filter (where place <= 10), '[]'::jsonb), 'self', (select entry from visible where mine)) from visible;
$$;
revoke all on function jq.standings(jsonb, text) from public, anon, authenticated, service_role;

-- Only the settings service can invoke this entry point. Keep existing
-- session validation, lockouts, version conflicts and lifecycle operations.
create or replace function public.jq_game(action text, payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
  identity_id uuid;
  address text;
  handle text := nullif(payload->>'username', '');
  display text := payload->>'visibility';
  previous text;
  previous_display text;
  search_term text;
  suffix constant text := '@players.jiuquest.invalid';
begin
  if action = 'leaderboard' then
    return jq.standings(payload->'weights', payload->>'hash');
  end if;

  if action = 'lookup' then
    select u.email into address from jq.players p join auth.users u on u.id = p.user_id
      where lower(p.username) = lower(handle) and u.deleted_at is null;
    return jsonb_build_object('email', address);
  end if;

  if action = 'profile' then
    select p.user_id, p.username, p.visibility into identity_id, previous, previous_display
      from jq.players p join jq.sessions s on s.user_id = p.user_id
      where s.token_hash = payload->>'hash' for update of p;
    result := public.jq_player('session', payload);
    if result#>>'{user,id}' is distinct from identity_id::text or identity_id is null
       or result#>>'{user,mustChangePassword}' = 'true' then return '{"denied":true}'; end if;
    address := result#>>'{user,email}';
    if coalesce(previous, '') is distinct from payload->>'previous'
       or (handle is null and (previous is not null or display = 'username'))
       or (display = 'email' and (address like '%' || suffix or
          (previous_display <> 'email' and payload->'confirmEmail' is distinct from 'true'::jsonb))) then
      return '{"conflict":true}';
    end if;
    begin
      update jq.players set username = handle, visibility = display where user_id = identity_id;
    exception when unique_violation then
      return '{"taken":true}';
    end;
    return jsonb_build_object('user', (result->'user') ||
      jsonb_build_object('username', handle, 'visibility', display));
  end if;

  if action = 'admin-list' then
    search_term := lower(btrim(coalesce(payload->>'search', '')));
    with directory as (
      select u.id, case when u.email like '%' || suffix then lower(p.username) || suffix else u.email end as email,
        case when u.email not like '%' || suffix then p.username end as handle,
        u.created_at as "createdAt", coalesce(p.failed_attempts, 0) as "failedAttempts",
        coalesce(p.locked, false) as locked, coalesce(p.archived, false) as archived,
        u.email_confirmed_at is not null as confirmed
      from auth.users u left join jq.players p on p.user_id = u.id
      where u.deleted_at is null and u.email is not null
    ), matching as (
      select * from directory d where strpos(lower(d.email), search_term) > 0
        or strpos(lower(d.handle), search_term) > 0
    ), page as (
      select * from matching order by (lower(email) = search_term) desc, "createdAt" desc, id
      limit 25 offset (greatest(1, (payload->>'page')::integer) - 1)::bigint * 25
    )
    select jsonb_build_object('players', coalesce((select jsonb_agg(page order by
      (lower(email) = search_term) desc, "createdAt" desc, id) from page), '[]'::jsonb),
      'total', (select count(*) from matching), 'limit', (select attempt_limit from jq.settings)) into result;
    return result;
  end if;
  if action = 'admin-delete' and payload->>'confirm' like '%' || suffix then
    select u.email into address from auth.users u join jq.players p on p.user_id = u.id
      where u.id = (payload->>'id')::uuid and u.email like '%' || suffix and p.archived
        and lower(p.username) || suffix = payload->>'confirm' for update of u;
    if not found then return '{"denied":true}'; end if;
    payload := payload || jsonb_build_object('confirm', address);
  end if;

  result := public.jq_player(action, payload);
  if action in ('login', 'session') and result ? 'user' then
    select username, visibility into handle, display from jq.players where user_id = (result#>>'{user,id}')::uuid;
    result := jsonb_set(result, '{user}', (result->'user') ||
      jsonb_build_object('username', handle, 'visibility', display));
  elsif action = 'save' and result ? 'version' then
    -- Same transaction as the versioned save. A failed or stale save never scores.
    update jq.players set score_stats = payload->'stats'
      where user_id = (select user_id from jq.sessions where token_hash = payload->>'hash');
  end if;
  return result;
end;
$$;
revoke all on function public.jq_game(text, jsonb) from public, anon, authenticated;
grant execute on function public.jq_game(text, jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
