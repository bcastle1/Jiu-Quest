-- Settle both fighters in one transaction. Existing finished matches keep
-- their original results, including forfeits that previously paid no win.
begin;
create or replace function jq.tournament_exit(
  game_id uuid, a_left boolean, b_left boolean, forfeited boolean, moment timestamptz
) returns void language plpgsql set search_path = '' as $$
declare
  ended jq.tournament_matches%rowtype;
begin
  update jq.tournament_matches set
      finished_at = moment, paused_at = null,
      reason = case when forfeited then 'forfeit' else 'abandoned' end,
      winner = case when a_left <> b_left and (penalties_enabled or forfeited)
                    then case when a_left then 1 else 0 end end,
      state = case when penalties_enabled and a_left <> b_left
                   then jsonb_set(state, '{exitWin}', 'true'::jsonb) else state end,
      a_penalty = a_left and penalties_enabled, b_penalty = b_left and penalties_enabled
    where id = game_id and finished_at is null and (a_left or b_left)
    returning * into ended;
  if not found or not ended.penalties_enabled then return; end if;

  -- A double disconnect charges both seats and has no winner.
  insert into jq.tournament_records as r(user_id, fighter_id, wins, penalties)
    select u, f, case when ended.winner = side then 1 else 0 end, charged::integer
      from (values (ended.a_user,ended.a_fighter,0,ended.a_penalty),
                   (ended.b_user,ended.b_fighter,1,ended.b_penalty)) seats(u,f,side,charged)
      order by u
    on conflict (user_id,fighter_id) do update set
      wins = r.wins + excluded.wins, penalties = r.penalties + excluded.penalties;
end;
$$;
revoke all on function jq.tournament_exit(uuid,boolean,boolean,boolean,timestamptz)
  from public, anon, authenticated, service_role;
commit;
