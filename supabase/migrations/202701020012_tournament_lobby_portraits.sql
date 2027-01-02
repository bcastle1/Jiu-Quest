-- Show the registered fighter's cached leaderboard portrait in the lobby.
begin;

create or replace function jq.tournament_player(
  account_id uuid, fighter_id text, include_fighter boolean, snapshot jsonb default null
) returns jsonb language plpgsql stable set search_path = '' as $$
declare
  handle text;
  shared boolean;
  label text;
  fighter jsonb;
  card jsonb;
  cached jsonb;
  stats jsonb;
  portrait jsonb;
  tournament_wins integer;
  tournament_losses bigint;
  tournament_penalties integer;
begin
  select p.username, p.visibility = 'username',
    case when snapshot is null then
      (select f from jsonb_array_elements(p.score_stats->'fighters') f
        where f->>'fighterId' = tournament_player.fighter_id limit 1) end,
    case when not include_fighter then null
      when snapshot is not null then snapshot->'fighter' else
      (select f from jsonb_array_elements(p.progress->'fighters') f where f->>'id' = tournament_player.fighter_id limit 1) end,
    coalesce(r.wins, 0), coalesce(r.losses, 0)::bigint + coalesce(r.penalties, 0), coalesce(r.penalties, 0)
    into handle, shared, cached, fighter, tournament_wins, tournament_losses, tournament_penalties
    from jq.players p
    left join jq.tournament_records r on snapshot is null and r.user_id = p.user_id
      and r.fighter_id = tournament_player.fighter_id
    where p.user_id = account_id;
  if not found or (include_fighter and fighter is null) then return null; end if;
  label := btrim(case when snapshot is null then cached->>'character' else snapshot->>'character' end);
  if coalesce(label, '') = '' or label like '%@%'
      or (not shared and lower(label) = lower(handle))
      or (lower(label) = lower(snapshot->>'username') and
          (not shared or lower(label) is distinct from lower(handle))) then
    label := 'Challenger';
  end if;
  card := jsonb_build_object('username', case when shared then handle end, 'character', label);
  if snapshot is null then
    -- Rank includes starter progress. The point counters already exclude it.
    -- Missing counters on older saves are zero. Never copy nested data.
    select jsonb_object_agg(k, case when jsonb_typeof(cached->k) = 'number'
        and cached->>k ~ '^[0-9]{1,15}$' then cached->k else '0'::jsonb end)
      into stats from unnest(array[
        'rank','belt','stripe','match','win','traditional','legendary','rivalDifficulty',
        'lossTraditional','lossLegendary','lossRival','rep','learned','mastered'
      ]) fields(k);
    card := card || jsonb_build_object('wins', tournament_wins, 'losses', tournament_losses,
      'penalties', tournament_penalties, 'stats', stats);

    -- Keep only public appearance fields. Older saves can lack a portrait.
    if jsonb_typeof(cached->'portrait') = 'object' then
      select jsonb_object_agg(k,v) into portrait
        from jsonb_each(cached->'portrait') fields(k,v)
       where (k = 'look' and v = '"unreal"'::jsonb)
          or (k = 'athleteHairStyled' and jsonb_typeof(v) = 'boolean')
          or (k in ('athleteSkinTone','athleteFacialHair') and v = 'null'::jsonb)
          or (k = 'athleteSkinTone' and jsonb_typeof(v) = 'string' and v#>>'{}' ~ '^#[0-9a-fA-F]{6}$')
          or (k in ('athleteFace','athleteHair','athleteHairColor','athleteBeard','athleteFacialHair')
              and jsonb_typeof(v) = 'string' and v#>>'{}' ~ '^[a-z0-9-]{1,32}$');
      if portrait is not null then
        card := card || jsonb_build_object('portrait',portrait);
      end if;
    end if;
  end if;
  if include_fighter then
    card := card || jsonb_build_object('fighter',
      (fighter - 'privateName' - 'publicAlias') || jsonb_build_object('name',label));
  end if;
  return card;
end;
$$;
revoke all on function jq.tournament_player(uuid,text,boolean,jsonb) from public, anon, authenticated, service_role;
commit;
