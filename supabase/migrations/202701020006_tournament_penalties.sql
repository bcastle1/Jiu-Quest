-- A forfeit or a confirmed disconnect is a separate per-fighter debit.
-- Existing games predate the rule. Never charge a historical abandonment.
begin;
alter table jq.tournament_records
  add column if not exists penalties integer not null default 0 check (penalties >= 0);
alter table jq.tournament_matches
  add column if not exists penalties_enabled boolean not null default false,
  add column if not exists a_penalty boolean not null default false,
  add column if not exists b_penalty boolean not null default false,
  add column if not exists paused_at timestamptz;
alter table jq.tournament_matches alter column penalties_enabled set default true;

-- The same row lock protects a submission, a forfeit and a timeout. The
-- transition to finished is the only operation that can record a penalty.
create or replace function jq.tournament_exit(
  game_id uuid, a_left boolean, b_left boolean, forfeited boolean, moment timestamptz
) returns void language plpgsql set search_path = '' as $$
declare
  ended jq.tournament_matches%rowtype;
begin
  update jq.tournament_matches set
      finished_at = moment, paused_at = null,
      reason = case when forfeited then 'forfeit' else 'abandoned' end,
      winner = case when forfeited then case when a_left then 1 else 0 end end,
      a_penalty = a_left and penalties_enabled, b_penalty = b_left and penalties_enabled
    where id = game_id and finished_at is null and (a_left or b_left)
    returning * into ended;
  if not found then return; end if;
  insert into jq.tournament_records as r(user_id, fighter_id, penalties)
    select u, f, 1 from (values (ended.a_user,ended.a_fighter,ended.a_penalty),
                                (ended.b_user,ended.b_fighter,ended.b_penalty)) seats(u,f,charged)
      where charged order by u
    on conflict (user_id,fighter_id) do update set penalties = r.penalties + 1;
end;
$$;
revoke all on function jq.tournament_exit(uuid,boolean,boolean,boolean,timestamptz)
  from public, anon, authenticated, service_role;

-- When neither browser is left to poll, settle before the next leaderboard
-- read or lobby cleanup. A participant holding the lock checks its own match.
create or replace function jq.expire_tournaments() returns void
language plpgsql set search_path = '' as $$
declare
  candidate uuid;
  cutoff timestamptz := clock_timestamp() - interval '2 minutes';
  expired_a boolean;
  expired_b boolean;
begin
  for candidate in
    select m.id from jq.tournament_matches m where m.finished_at is null
      and exists (select from jq.tournament_lobby l where l.match_id = m.id and l.seen_at < cutoff)
      for update skip locked
  loop
    -- Recheck both timestamps after obtaining the lock.
    select a.seen_at < cutoff, b.seen_at < cutoff into expired_a, expired_b
      from jq.tournament_matches m
      join jq.tournament_lobby a on a.match_id = m.id and a.user_id = m.a_user
      join jq.tournament_lobby b on b.match_id = m.id and b.user_id = m.b_user
      where m.id = candidate;
    if found and (expired_a or expired_b) then
      perform jq.tournament_exit(candidate, expired_a, expired_b, false, clock_timestamp());
    end if;
  end loop;
end;
$$;
revoke all on function jq.expire_tournaments() from public, anon, authenticated, service_role;

create or replace function public.jq_tournament(action text, payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  viewer uuid;
  previous_match uuid;
  me jq.tournament_lobby%rowtype;
  rival jq.tournament_lobby%rowtype;
  game jq.tournament_matches%rowtype;
  moment timestamptz;
  cutoff timestamptz;
  stale_before timestamptz;
  paused_from timestamptz;
  disconnect_at timestamptz;
  start_time timestamptz;
  side integer;
  victor integer;
  drawn boolean;
  voided boolean;
  outcome text;
  duration integer;
  choice jsonb;
  first_card jsonb;
  second_card jsonb;
  lobby jsonb;
  private_match jsonb;
begin
  select user_id into viewer from jq.presence_sessions where token_hash = payload->>'hash';
  if not found then return '{"denied":true}'; end if;
  if action is null or action not in ('status','enter','open','cancel','join','submit','resolve','dismiss','leave') then
    return '{"error":"conflict"}';
  end if;

  -- Acquire both seats in the same order for simultaneous challenges and
  -- match requests. A request that waited through a pairing must retry.
  select match_id into previous_match from jq.tournament_lobby where user_id = viewer;
  perform 1 from jq.tournament_lobby l
    where l.user_id = viewer or l.match_id = previous_match
       or (action = 'join' and l.seat::text = payload->>'seat')
    order by l.user_id for update;
  select * into me from jq.tournament_lobby where user_id = viewer for update;
  if me.match_id is distinct from previous_match then return '{"error":"conflict"}'; end if;
  if me.match_id is not null then
    select * into game from jq.tournament_matches
      where id = me.match_id and viewer in (a_user,b_user) for update;
    if not found then return '{"error":"missing"}'; end if;
    side := case when viewer = game.a_user then 0 else 1 end;
    select * into rival from jq.tournament_lobby where match_id = game.id and user_id <> viewer;
  end if;
  -- Expose and enforce one identical deadline at the browser's precision.
  moment := date_trunc('milliseconds',clock_timestamp());
  cutoff := moment - interval '2 minutes';
  -- Active matches poll about once a second. Tolerate network jitter before
  -- holding the exchange. The disconnect deadline is still the last contact + 2m.
  stale_before := moment - interval '6 seconds';
  if not exists (select from jq.presence_sessions where token_hash = payload->>'hash' and user_id = viewer) then
    return '{"denied":true}';
  end if;

  if game.id is not null and game.finished_at is null then
    if rival.user_id is null or exists (
        select from jq.tournament_lobby l join jq.players p on p.user_id = l.user_id
          where l.match_id = game.id and not exists (
            select from jsonb_array_elements(p.progress->'fighters') f where f->>'id' = l.fighter_id)) then
      -- A deleted fighter is no longer eligible to play. The remaining
      -- fighter's connection is unrelated to the administrative cancellation.
      update jq.tournament_matches set finished_at = moment, paused_at = null, reason = 'abandoned'
        where id = game.id returning * into game;
    elsif me.seen_at < cutoff or rival.seen_at < cutoff then
      -- Check the stored timestamps before crediting a returning browser.
      perform jq.tournament_exit(game.id,
        (case when side = 0 then me.seen_at else rival.seen_at end) < cutoff,
        (case when side = 1 then me.seen_at else rival.seen_at end) < cutoff,
        false, moment);
      select * into game from jq.tournament_matches where id = me.match_id;
    else
      -- Preserve the current round and sealed submissions while either
      -- player is away. This also handles two sleeping browsers with no poller.
      paused_from := game.paused_at;
      if paused_from is null and least(me.seen_at, rival.seen_at) < stale_before
          and (game.moves->0 = 'null'::jsonb or game.moves->1 = 'null'::jsonb) then
        paused_from := least(moment, greatest(game.starts_at, least(me.seen_at, rival.seen_at) + interval '6 seconds'));
      end if;
      if paused_from is not null and rival.seen_at < stale_before then
        disconnect_at := rival.seen_at + interval '2 minutes';
        if game.paused_at is null then
          update jq.tournament_matches set paused_at = paused_from where id = game.id returning * into game;
        end if;
      elsif paused_from is not null then
        update jq.tournament_matches set paused_at = null,
            starts_at = starts_at + (moment - paused_from), deadline = deadline + (moment - paused_from)
          where id = game.id returning * into game;
      end if;
    end if;
  end if;
  if me.user_id is not null and game.id is null and (me.seen_at < cutoff
     or not exists (select from jq.tournament_available where user_id = viewer)) then
    delete from jq.tournament_lobby where user_id = viewer;
    me := null;
  end if;

  if action = 'enter' then
    perform jq.expire_tournaments();
    -- Clear expired seats and old results without blocking unrelated matches.
    delete from jq.tournament_lobby where user_id in (
      select l.user_id from jq.tournament_lobby l where l.user_id <> viewer
        and ((l.match_id is null and l.seen_at < cutoff) or (l.seen_at < moment - interval '15 minutes'
          and exists (select from jq.tournament_matches m where m.id = l.match_id and m.finished_at is not null)))
        for update skip locked);
    delete from jq.tournament_matches m where not exists
      (select from jq.tournament_lobby l where l.match_id = m.id);
    if game.id is null then
      if not exists (select from jq.players p where p.user_id = viewer
          and p.progress->>'selectedFighterId' = payload->>'fighterId')
         or jq.tournament_player(viewer, payload->>'fighterId', true) is null then
        return '{"error":"fighter"}';
      end if;
      if me.user_id is null then
        insert into jq.tournament_lobby(user_id,token_hash,fighter_id,seen_at)
          values (viewer,payload->>'hash',payload->>'fighterId',moment)
          on conflict do nothing returning * into me;
        if not found then return '{"error":"conflict"}'; end if;
      end if;
    end if;
  elsif action = 'leave' then
    if payload->>'matchId' is distinct from me.match_id::text then return '{"error":"conflict"}'; end if;
    if game.id is null then
      delete from jq.tournament_lobby where user_id = viewer;
      return jsonb_build_object('now',floor(extract(epoch from moment)*1000)::bigint,
        'seat',null,'lobby','[]'::jsonb,'match',null);
    elsif game.finished_at is null then
      perform jq.tournament_exit(game.id,side = 0,side = 1,true,moment);
      select * into game from jq.tournament_matches where id = me.match_id;
    end if;
    -- Keep the final report until dismissal, also on a retried request.
  elsif action <> 'status' and me.user_id is null then
    return '{"error":"missing"}';
  end if;

  if action in ('open','cancel','join') then
    if me.match_id is not null then return '{"error":"busy"}'; end if;
    if action = 'join' then
      select * into rival from jq.tournament_available l where l.seat::text = payload->>'seat'
        and l.user_id <> viewer and l.is_open and l.seen_at >= stale_before;
      if not found then return '{"error":"busy"}'; end if;
      if (payload->>'seconds' ~ '^([1-9]|[1-9][0-9]|1[01][0-9]|120)$') is not true
          or jsonb_typeof(payload->'rules') is distinct from 'object' then
        return '{"error":"conflict"}';
      end if;
      duration := (payload->>'seconds')::integer;
      first_card := jq.tournament_player(rival.user_id, rival.fighter_id, true);
      second_card := jq.tournament_player(viewer, me.fighter_id, true);
      if first_card is null or second_card is null then return '{"error":"fighter"}'; end if;
      start_time := moment + interval '3 seconds';
      insert into jq.tournament_matches(a_user,b_user,a_fighter,b_fighter,players,rules,seconds,starts_at,deadline)
        values (rival.user_id,viewer,rival.fighter_id,me.fighter_id,jsonb_build_array(first_card,second_card),
          payload->'rules',duration,start_time,start_time + make_interval(secs => duration))
        returning * into game;
      update jq.tournament_lobby set is_open = false, match_id = game.id where user_id in (viewer,rival.user_id);
      side := 1;
    else
      update jq.tournament_lobby set is_open = (action = 'open'),
          seat = case when action = 'cancel' then gen_random_uuid() else seat end
        where user_id = viewer;
    end if;
  elsif action in ('submit','resolve','dismiss') then
    if game.id is null or payload->>'matchId' is distinct from game.id::text then
      return '{"error":"missing"}';
    end if;
    if action = 'dismiss' then
      if game.finished_at is null then return '{"error":"busy"}'; end if;
      update jq.tournament_lobby set match_id = null, seat = gen_random_uuid() where user_id = viewer;
      if not exists (select from jq.tournament_available where user_id = viewer) then
        delete from jq.tournament_lobby where user_id = viewer;
        me := null;
      end if;
      game := null;
    elsif game.finished_at is not null or game.paused_at is not null or payload->'round' is distinct from to_jsonb(game.round) then
      return '{"error":"conflict"}';
    elsif action = 'submit' then
      if moment >= game.deadline then return '{"error":"late"}'; end if;
      if moment < game.starts_at or game.moves->side <> 'null'::jsonb
          or (payload->>'moveId' ~ '^[a-zA-Z0-9_.:-]{1,100}$') is not true
          or jsonb_typeof(payload->'order') is distinct from 'array' then return '{"error":"conflict"}'; end if;
      if jsonb_array_length(payload->'order') > 64 or exists (
         select from jsonb_array_elements(payload->'order') x
          where jsonb_typeof(x) <> 'number' or x::text !~ '^(0|[1-9]|[1-5][0-9]|6[0-3])$') then
        return '{"error":"conflict"}';
      end if;
      choice := jsonb_build_object('moveId',payload->>'moveId','order',payload->'order',
        'elapsedMs',floor(extract(epoch from moment - game.starts_at)*1000)::bigint);
      update jq.tournament_matches set moves = jsonb_set(moves,array[side::text],choice),
          a_played = a_played or side = 0, b_played = b_played or side = 1
        where id = game.id returning * into game;
    else
      -- The service alone supplies a resolved round. The lock, round and
      -- finished checks prevent two pollers from applying a result twice.
      if (moment < game.deadline and (game.moves->0 = 'null'::jsonb or game.moves->1 = 'null'::jsonb))
         or jsonb_typeof(payload->'state') is distinct from 'object'
         or jsonb_typeof(payload->'result') is distinct from 'object'
         or (payload->'winner' is not null and payload->'winner' not in ('0','1','null')) then
        return '{"error":"conflict"}';
      end if;
      victor := (payload->>'winner')::integer;
      drawn := coalesce(payload->'draw' = 'true'::jsonb, false);
      voided := coalesce(payload->'void' = 'true'::jsonb, false) or not (game.a_played and game.b_played);
      if drawn and victor is not null then return '{"error":"conflict"}'; end if;
      if victor is not null or drawn then
        outcome := case when voided then 'abandoned' when drawn then 'draw' else 'completed' end;
        update jq.tournament_matches set state = payload->'state', result = payload->'result',
            finished_at = moment, reason = outcome, winner = case when not voided then victor end
          where id = game.id returning * into game;
        if outcome = 'completed' then
          insert into jq.tournament_records as r(user_id,fighter_id,wins,losses)
            values (game.a_user,game.a_fighter,1-victor,victor),
                   (game.b_user,game.b_fighter,victor,1-victor)
            on conflict (user_id,fighter_id) do update
              set wins = r.wins + excluded.wins, losses = r.losses + excluded.losses;
        end if;
      else
        if game.round >= 10 then return '{"error":"conflict"}'; end if;
        start_time := moment + interval '6 seconds';
        update jq.tournament_matches set state = payload->'state', result = payload->'result',
            round = round + 1, moves = '[null,null]', starts_at = start_time,
            deadline = start_time + make_interval(secs => seconds)
          where id = game.id returning * into game;
      end if;
    end if;
  end if;

  if me.user_id is not null then
    update jq.tournament_lobby set seen_at = moment, token_hash = payload->>'hash'
      where user_id = viewer returning * into me;
  end if;
  if game.id is not null then
    private_match := jsonb_build_object('id',game.id,'side',side,'players',jsonb_build_array(
        jq.tournament_player(game.a_user,game.a_fighter,true,game.players->0),
        jq.tournament_player(game.b_user,game.b_fighter,true,game.players->1)),
      'round',game.round,'seconds',game.seconds,
      'startsAt',floor(extract(epoch from game.starts_at)*1000)::bigint,
      'deadline',floor(extract(epoch from game.deadline)*1000)::bigint,
      'moves',game.moves,'state',game.state,'result',game.result,
      'paused',game.paused_at is not null,
      'disconnectAt',case when game.paused_at is not null then floor(extract(epoch from disconnect_at)*1000)::bigint end,
      'penaltiesEnabled',game.penalties_enabled,
      'penalized',case when side = 0 then game.a_penalty else game.b_penalty end,
      'disconnected',game.reason = 'abandoned' and (game.a_penalty or game.b_penalty),
      'finished',game.finished_at is not null,'winner',game.winner,'reason',game.reason,'rules',game.rules);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('seat',l.seat,
      'status',case when m.id is not null and m.finished_at is null then 'playing'
                    when l.is_open and (l.user_id = viewer or l.seen_at >= stale_before) then 'open' else 'waiting' end,
      'player',jq.tournament_player(l.user_id,l.fighter_id,l.user_id = viewer))
      order by l.seat), '[]'::jsonb)
    into lobby from jq.tournament_available l left join jq.tournament_matches m on m.id = l.match_id
    where l.seen_at >= cutoff;
  return jsonb_build_object('now',floor(extract(epoch from moment)*1000)::bigint,
    'seat',me.seat,'lobby',lobby,'match',private_match);
end;
$$;

revoke all on function public.jq_tournament(text,jsonb) from public, anon, authenticated;
grant execute on function public.jq_tournament(text,jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
