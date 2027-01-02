-- Forfeits and confirmed disconnects count as losses on each fighter's record.
-- They earn no completion points, loss bonus or advantage in a tie.
create or replace function jq.standings(weights jsonb, session_hash text) returns jsonb
language sql volatile set search_path = '' as $$
  -- Two disconnected players may stop polling at the same time. Settle
  -- their match before taking the snapshot used to rank the next request.
  select jq.expire_tournaments();

  with viewer as (
    select p.user_id, p.progress->>'selectedFighterId' as selected
      from jq.sessions s join jq.players p on p.user_id = s.user_id
     where s.token_hash = session_hash and s.expires_at > now() and not p.locked and not p.archived
  ), tournament_rates as (
    -- Keep these totals in sync with tournamentPoints in leaderboardWeights.js.
    -- Difficulty 98 gives 78 levels above 20, or seven whole ten-level steps.
    select coalesce((weights->>'match')::bigint, 0) + coalesce((weights->>'win')::bigint, 0)
             + coalesce((weights->>'legendary')::bigint, 0) + 78 * coalesce((weights->>'rivalDifficulty')::bigint, 0) + 5 as win_points,
           coalesce((weights->>'match')::bigint, 0) + coalesce((weights->>'lossLegendary')::bigint, 0)
             + 7 * coalesce((weights->>'lossRival')::bigint, 0) + 2 as loss_points
  ), scores as (
    select u.id, u.created_at, f.stats, f.stats->>'fighterId' as fighter_id,
      v.user_id is not null as mine, v.selected = (f.stats->>'fighterId') as active, p.visibility,
      case when p.visibility = 'username' then p.username
           when p.visibility = 'email' and u.email not like '%@players.jiuquest.invalid' then u.email
           else null end as display_name,
      tr.wins as tournament_wins, tr.losses as tournament_losses, tr.penalties as tournament_penalties,
      coalesce((f.stats->>'match')::bigint, 0) + coalesce(tr.wins, 0) + coalesce(tr.losses, 0) as completed_count,
      coalesce((f.stats->>'win')::bigint, 0) + coalesce(tr.wins, 0) as win_count,
      coalesce((select sum(w.value::bigint * (f.stats->>w.key)::bigint)
                from jsonb_each_text(weights - array['maxFightersPerAccount','tournament','lossTournament','tournamentPenalty']) w), 0)::bigint
        + coalesce(tr.wins, 0) * rates.win_points
        + (coalesce(tr.losses, 0) - coalesce(tr.penalties, 0)) * rates.loss_points as score
    from jq.players p join auth.users u on u.id = p.user_id
    left join viewer v on v.user_id = p.user_id
    cross join lateral jsonb_array_elements(p.score_stats->'fighters') as f(stats)
    left join jq.tournament_records tr on tr.user_id = p.user_id and tr.fighter_id = (f.stats->>'fighterId')
    cross join tournament_rates rates
    where u.email_confirmed_at is not null and u.deleted_at is null and u.email is not null
      and (u.raw_app_meta_data->>'must_change_password') is distinct from 'true'
      and not p.archived
  ), ordered as (
    -- A single tie-break order determines both roster eligibility and place.
    select *, row_number() over (order by score desc,
      win_count desc, completed_count desc,
      created_at, id, fighter_id collate "C") as score_order from scores
  ), qualified as (
    select *, score > 0 and row_number() over (partition by id order by score_order) <=
      case when jsonb_typeof(weights->'maxFightersPerAccount') = 'number'
             and weights->>'maxFightersPerAccount' ~ '^([1-9]|1[0-9]|2[0-5])$'
           then (weights->>'maxFightersPerAccount')::integer else 2 end as eligible
    from ordered
  ), placed as (
    select *, case when eligible then count(*) filter (where eligible) over (order by score_order) end as place
    from qualified
  ), online_accounts as (
    select distinct s.user_id from jq.presence t
      join jq.presence_sessions s on s.token_hash = t.token_hash
     where t.expires_at > statement_timestamp()
  ), visible as (
    select place, mine, active, fighter_id, score_order,
      jsonb_build_object('place', place, 'score', score,
        'online', id in (select user_id from online_accounts),
        'name', case when place <= 10 or (place <= 25 and visibility = 'username') then display_name end,
        'character', stats->>'character', 'portrait', stats->'portrait',
        -- Only publish the fighter summary prepared by the service. The
        -- service checks technique IDs against the current curriculum.
        'profile', case when jsonb_typeof(stats->'profile') = 'object' then jsonb_build_object(
          'giTop', case when stats#>>'{profile,giTop}' ~ '^#[0-9a-fA-F]{6}$' then stats#>>'{profile,giTop}' end,
          'giPants', case when stats#>>'{profile,giPants}' ~ '^#[0-9a-fA-F]{6}$' then stats#>>'{profile,giPants}' end,
          'emblem', case when stats#>>'{profile,emblem}' in ('none','triangle','lion','wave','star','phoenix','mountain')
                         then stats#>>'{profile,emblem}' end,
          'cleanReps', case when jsonb_typeof(stats#>'{profile,cleanReps}') = 'number'
                              and stats#>>'{profile,cleanReps}' ~ '^[0-9]+$'
                            then stats#>'{profile,cleanReps}' else '0'::jsonb end,
          'techniques', coalesce((
            select jsonb_object_agg(move.key, move.value)
              from jsonb_each(case when jsonb_typeof(stats#>'{profile,techniques}') = 'object'
                then stats#>'{profile,techniques}' else '{}'::jsonb end) move
             where move.key ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
               and jsonb_typeof(move.value) = 'number' and move.value::text ~ '^([5-9]|[1-4][0-9]|50)$'
          ), '{}'::jsonb)
        ) end,
        -- Each belt has five display states (zero through four stripes).
        -- Rank includes starter progress, unlike the scored promotion count.
        'belt', case coalesce((stats->>'rank')::integer, 0) / 5
          when 1 then 'blue' when 2 then 'purple' when 3 then 'brown' when 4 then 'black'
          else 'white' end,
        'stripes', coalesce((stats->>'rank')::integer % 5, 0),
        'matches', completed_count + coalesce(tournament_penalties, 0),
        'wins', win_count,
        -- Only the scoring inputs are public. Keep fighter IDs and
        -- any future private save fields out of the point breakdown.
        'counts', jsonb_strip_nulls(jsonb_build_object(
          'belt', coalesce((stats->>'belt')::bigint, 0),
          'stripe', coalesce((stats->>'stripe')::bigint, 0),
          'match', completed_count,
          'win', win_count,
          'tournament', nullif(tournament_wins, 0),
          'lossTournament', nullif(tournament_losses, 0),
          'tournamentPenalty', nullif(tournament_penalties, 0),
          'traditional', coalesce((stats->>'traditional')::bigint, 0),
          'legendary', coalesce((stats->>'legendary')::bigint, 0),
          'rivalDifficulty', coalesce((stats->>'rivalDifficulty')::bigint, 0),
          'lossTraditional', coalesce((stats->>'lossTraditional')::bigint, 0),
          'lossLegendary', coalesce((stats->>'lossLegendary')::bigint, 0),
          'lossRival', coalesce((stats->>'lossRival')::bigint, 0),
          'rep', coalesce((stats->>'rep')::bigint, 0),
          'learned', coalesce((stats->>'learned')::bigint, 0),
          'mastered', coalesce((stats->>'mastered')::bigint, 0)
        ))) as entry
    from placed where place <= 100 or mine
  )
  select jsonb_build_object(
    'leaders', coalesce(jsonb_agg(entry order by place) filter (where place <= 100), '[]'::jsonb),
    'self', (select entry from visible where mine and active),
    'roster', coalesce(jsonb_agg(entry || jsonb_build_object('fighterId', fighter_id, 'active', active)
      order by score_order) filter (where mine), '[]'::jsonb)
  ) from visible;
$$;
revoke all on function jq.standings(jsonb, text) from public, anon, authenticated, service_role;
