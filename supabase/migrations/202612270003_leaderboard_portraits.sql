-- The active fighter supplies the portrait and rank. The score still uses roster bests.
begin;
create or replace function jq.standings(weights jsonb, session_hash text) returns jsonb
language sql stable set search_path = '' as $$
  with scores as (
    select u.id, u.created_at, p.score_stats as stats,
      coalesce((p.score_stats->>'activeRank')::integer, (p.score_stats->>'rank')::integer, 1) as fighter_rank,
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
        'portrait', stats->'portrait',
        'belt', case when fighter_rank = 4 then 'blue' else 'white' end,
        'stripes', fighter_rank % 4,
        'matches', coalesce((stats->>'match')::bigint, 0),
        'wins', coalesce((stats->>'win')::bigint, 0)) as entry
    from placed where place <= 10 or id = (select user_id from viewer)
  )
  select jsonb_build_object('leaders', coalesce(jsonb_agg(entry order by place)
      filter (where place <= 10), '[]'::jsonb), 'self', (select entry from visible where mine)) from visible;
$$;
revoke all on function jq.standings(jsonb, text) from public, anon, authenticated, service_role;

commit;
