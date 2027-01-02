-- Ephemeral browser tabs, independent of gameplay history and leaderboard rank.
begin;

create table if not exists jq.presence (
  tab_id uuid primary key,
  token_hash text references jq.sessions(token_hash) on delete cascade,
  expires_at timestamptz not null
);
create index if not exists jq_presence_session on jq.presence(token_hash) where token_hash is not null;
create index if not exists jq_presence_expiry on jq.presence(expires_at);
alter table jq.presence enable row level security;

-- Apply the same eligibility rules when accepting a heartbeat and when
-- displaying the roster, even if the account changed between requests.
create or replace view jq.presence_sessions as
  select s.token_hash, s.user_id
    from jq.sessions s
    join jq.players p on p.user_id = s.user_id
    join auth.users u on u.id = p.user_id
   where s.expires_at > statement_timestamp() and not p.locked and not p.archived
     and u.deleted_at is null and u.email_confirmed_at is not null
     and u.raw_app_meta_data->>'must_change_password' is distinct from 'true';
revoke all on jq.presence, jq.presence_sessions from public, anon, authenticated, service_role;

create or replace function public.jq_presence(action text, payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_hash text := payload->>'hash';
  v_viewer uuid;
  v_tab uuid;
  v_now timestamptz := statement_timestamp();
  v_result jsonb;
begin
  if action is null or action not in ('join', 'leave', 'list')
     or jsonb_typeof(payload) is distinct from 'object' then
    return '{"denied":true}';
  end if;
  if payload ? 'hash' then
    select user_id into v_viewer from jq.presence_sessions where token_hash = v_hash;
    if not found then return '{"denied":true}'; end if;
  end if;

  if action in ('join', 'leave') then
    if (payload->>'tab' ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') is not true then
      return '{"denied":true}';
    end if;
    v_tab := (payload->>'tab')::uuid;
    delete from jq.presence where expires_at <= v_now;
    if action = 'leave' then
      delete from jq.presence where tab_id = v_tab and token_hash is not distinct from v_hash;
      return '{"ok":true}';
    end if;
    insert into jq.presence as t(tab_id, token_hash, expires_at)
      values (v_tab, v_hash, v_now + interval '45 seconds')
      on conflict (tab_id) do update set expires_at = excluded.expires_at
        where t.token_hash is not distinct from excluded.token_hash;
    if not found then return '{"denied":true}'; end if;
  end if;

  -- Resolve the current public label at read time. Only the selected fighter's
  -- server-prepared character may substitute for a missing or private username.
  -- Email sharing on the leaderboard does not extend to the online list.
  with online as (
    select distinct s.user_id from jq.presence t
      join jq.presence_sessions s on s.token_hash = t.token_hash
     where t.expires_at > v_now
  ), labels as (
    select coalesce(p.user_id = v_viewer, false) as mine,
      coalesce(case when p.visibility = 'username' then p.username end,
        (select btrim(f.stats->>'character')
           from jsonb_array_elements(p.score_stats->'fighters') as f(stats)
          where f.stats->>'fighterId' = p.progress->>'selectedFighterId'
            and jsonb_typeof(f.stats->'character') = 'string'
            and btrim(f.stats->>'character') <> ''
            and f.stats->>'character' not like '%@%'
            and lower(btrim(f.stats->>'character')) is distinct from lower(p.username)
          limit 1), 'Challenger') as name
      from online join jq.players p on p.user_id = online.user_id
  )
  select jsonb_build_object(
    'players', coalesce(jsonb_agg(jsonb_build_object('name', name, 'mine', mine)
      order by lower(name), name, mine desc), '[]'::jsonb),
    'guests', (select count(*) from jq.presence where token_hash is null and expires_at > v_now)
  ) into v_result from labels;
  return v_result;
end;
$$;

revoke all on function public.jq_presence(text, jsonb) from public, anon, authenticated;
grant execute on function public.jq_presence(text, jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
