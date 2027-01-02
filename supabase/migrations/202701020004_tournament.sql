-- The account service validates moves and calculates outcomes. Only this
-- transaction can pair seats, accept a timed move or award a match record.
begin;

create table if not exists jq.tournament_records (
  user_id uuid not null references jq.players(user_id) on delete cascade,
  fighter_id text not null,
  wins integer not null default 0 check (wins >= 0),
  losses integer not null default 0 check (losses >= 0),
  primary key (user_id, fighter_id)
);

create table if not exists jq.tournament_matches (
  id uuid primary key default gen_random_uuid(),
  a_user uuid not null references jq.players(user_id) on delete cascade,
  b_user uuid not null references jq.players(user_id) on delete cascade,
  a_fighter text not null,
  b_fighter text not null,
  players jsonb not null,
  rules jsonb not null,
  round integer not null default 1 check (round between 1 and 10),
  seconds integer not null check (seconds between 1 and 120),
  starts_at timestamptz not null,
  deadline timestamptz not null,
  moves jsonb not null default '[null,null]',
  a_played boolean not null default false,
  b_played boolean not null default false,
  state jsonb not null default '{}',
  result jsonb,
  finished_at timestamptz,
  winner smallint check (winner in (0,1)),
  reason text check (reason in ('completed','draw','abandoned','forfeit')),
  check (a_user <> b_user),
  check ((finished_at is null) = (reason is null))
);
create index if not exists jq_tournament_a on jq.tournament_matches(a_user);
create index if not exists jq_tournament_b on jq.tournament_matches(b_user);

-- A single row per account controls admission across all tabs and devices.
-- Clearing one player's finished match leaves the other result available.
create table if not exists jq.tournament_lobby (
  user_id uuid primary key references jq.players(user_id) on delete cascade,
  token_hash text references jq.sessions(token_hash) on delete set null,
  seat uuid not null unique default gen_random_uuid(),
  fighter_id text not null,
  is_open boolean not null default false,
  seen_at timestamptz not null,
  match_id uuid references jq.tournament_matches(id) on delete set null,
  check (not is_open or match_id is null)
);
create index if not exists jq_tournament_seen on jq.tournament_lobby(seen_at);
create index if not exists jq_tournament_session on jq.tournament_lobby(token_hash);
create index if not exists jq_tournament_match on jq.tournament_lobby(match_id) where match_id is not null;
alter table jq.tournament_records enable row level security;
alter table jq.tournament_matches enable row level security;
alter table jq.tournament_lobby enable row level security;

-- Another login on the same account cannot keep a revoked offer open.
-- Once paired, selection changes are harmless, but deletion ends the match.
create or replace view jq.tournament_available as
  select l.* from jq.tournament_lobby l
    join jq.presence_sessions s on s.token_hash = l.token_hash and s.user_id = l.user_id
    join jq.players p on p.user_id = l.user_id
   where (l.match_id is not null or l.fighter_id = p.progress->>'selectedFighterId')
     and exists (select from jsonb_array_elements(p.progress->'fighters') f where f->>'id' = l.fighter_id);
revoke all on jq.tournament_records, jq.tournament_matches, jq.tournament_lobby, jq.tournament_available
  from public, anon, authenticated, service_role;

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
begin
  select p.username, p.visibility = 'username',
    case when snapshot is not null then snapshot->>'character' else
      (select f->>'character' from jsonb_array_elements(p.score_stats->'fighters') f
        where f->>'fighterId' = fighter_id limit 1) end,
    case when not include_fighter then null
      when snapshot is not null then snapshot->'fighter' else
      (select f from jsonb_array_elements(p.progress->'fighters') f where f->>'id' = fighter_id limit 1) end
    into handle, shared, label, fighter from jq.players p where p.user_id = account_id;
  if not found or (include_fighter and fighter is null) then return null; end if;
  label := btrim(label);
  if coalesce(label, '') = '' or label like '%@%'
      or (not shared and lower(label) = lower(handle))
      or (lower(label) = lower(snapshot->>'username') and
          (not shared or lower(label) is distinct from lower(handle))) then
    label := 'Challenger';
  end if;
  card := jsonb_build_object('username', case when shared then handle end, 'character', label);
  if include_fighter then
    card := card || jsonb_build_object('fighter',
      (fighter - 'privateName' - 'publicAlias') || jsonb_build_object('name',label));
  end if;
  return card;
end;
$$;
revoke all on function jq.tournament_player(uuid,text,boolean,jsonb) from public, anon, authenticated, service_role;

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
  cutoff := moment - interval '45 seconds';
  if not exists (select from jq.presence_sessions where token_hash = payload->>'hash' and user_id = viewer) then
    return '{"denied":true}';
  end if;

  if game.id is not null and me.token_hash is distinct from payload->>'hash' then
    update jq.tournament_lobby set token_hash = payload->>'hash' where user_id = viewer;
  end if;
  if game.id is not null and game.finished_at is null and (
      me.seen_at <= cutoff or rival.user_id is null or rival.seen_at <= cutoff
      or (select count(*) from jq.tournament_available where match_id = game.id) <> 2) then
    update jq.tournament_matches set finished_at = moment, reason = 'abandoned'
      where id = game.id returning * into game;
  end if;
  if me.user_id is not null and game.id is null and (me.seen_at <= cutoff
     or not exists (select from jq.tournament_available where user_id = viewer)) then
    delete from jq.tournament_lobby where user_id = viewer;
    me := null;
  end if;

  if action = 'enter' then
    -- Clear expired seats and old results without blocking unrelated matches.
    delete from jq.tournament_lobby where user_id in (
      select l.user_id from jq.tournament_lobby l where l.user_id <> viewer
        and ((l.match_id is null and l.seen_at <= cutoff) or l.seen_at < moment - interval '15 minutes')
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
    if game.id is not null and game.finished_at is null then
      update jq.tournament_matches set finished_at = moment, winner = 1 - side, reason = 'forfeit'
        where id = game.id;
    end if;
    delete from jq.tournament_lobby where user_id = viewer;
    return jsonb_build_object('now',floor(extract(epoch from moment)*1000)::bigint,
      'seat',null,'lobby','[]'::jsonb,'match',null);
  elsif action <> 'status' and me.user_id is null then
    return '{"error":"missing"}';
  end if;

  if action in ('open','cancel','join') then
    if me.match_id is not null then return '{"error":"busy"}'; end if;
    if action = 'join' then
      select * into rival from jq.tournament_available l where l.seat::text = payload->>'seat'
        and l.user_id <> viewer and l.is_open and l.seen_at > cutoff;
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
    elsif game.finished_at is not null or payload->'round' is distinct from to_jsonb(game.round) then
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
      'finished',game.finished_at is not null,'winner',game.winner,'reason',game.reason,'rules',game.rules);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('seat',l.seat,
      'status',case when m.id is not null and m.finished_at is null then 'playing'
                    when l.is_open then 'open' else 'waiting' end,
      'player',jq.tournament_player(l.user_id,l.fighter_id,l.user_id = viewer))
      order by l.seat), '[]'::jsonb)
    into lobby from jq.tournament_available l left join jq.tournament_matches m on m.id = l.match_id
    where l.seen_at > cutoff;
  return jsonb_build_object('now',floor(extract(epoch from moment)*1000)::bigint,
    'seat',me.seat,'lobby',lobby,'match',private_match);
end;
$$;

revoke all on function public.jq_tournament(text,jsonb) from public, anon, authenticated;
grant execute on function public.jq_tournament(text,jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
