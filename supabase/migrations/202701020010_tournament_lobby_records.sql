-- Each lobby seat shows the Tournament record of its registered fighter.
-- The record includes losses by forfeit or disconnect, even for unranked fighters.
begin;
-- Match fighters are frozen, but public identity choices always follow current
-- account settings. Never use a private rename or an email as a lobby label.
create or replace function jq.tournament_player(
  account_id uuid, fighter_id text, include_fighter boolean, snapshot jsonb default null
) returns jsonb language plpgsql stable set search_path = '' as $$
declare
  handle text;
  shared boolean;
  label text;
  fighter jsonb;
  card jsonb;
  tournament_wins integer;
  tournament_losses bigint;
begin
  select p.username, p.visibility = 'username',
    case when snapshot is not null then snapshot->>'character' else
      (select f->>'character' from jsonb_array_elements(p.score_stats->'fighters') f
        where f->>'fighterId' = tournament_player.fighter_id limit 1) end,
    case when not include_fighter then null
      when snapshot is not null then snapshot->'fighter' else
      (select f from jsonb_array_elements(p.progress->'fighters') f where f->>'id' = tournament_player.fighter_id limit 1) end,
    coalesce(r.wins, 0), coalesce(r.losses, 0)::bigint + coalesce(r.penalties, 0)
    into handle, shared, label, fighter, tournament_wins, tournament_losses
    from jq.players p
    left join jq.tournament_records r on snapshot is null and r.user_id = p.user_id
      and r.fighter_id = tournament_player.fighter_id
    where p.user_id = account_id;
  if not found or (include_fighter and fighter is null) then return null; end if;
  label := btrim(label);
  if coalesce(label, '') = '' or label like '%@%'
      or (not shared and lower(label) = lower(handle))
      or (lower(label) = lower(snapshot->>'username') and
          (not shared or lower(label) is distinct from lower(handle))) then
    label := 'Challenger';
  end if;
  card := jsonb_build_object('username', case when shared then handle end, 'character', label);
  if snapshot is null then
    card := card || jsonb_build_object('wins', tournament_wins, 'losses', tournament_losses);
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
