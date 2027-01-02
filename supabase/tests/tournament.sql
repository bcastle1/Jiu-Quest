-- Run only in an empty, isolated database after the tournament migration.
begin;
set local plpgsql.check_asserts = on;

do $test$
declare
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  c uuid := gen_random_uuid();
  host jsonb := jsonb_build_object('hash',repeat('a',64));
  guest jsonb := jsonb_build_object('hash',repeat('b',64));
  spectator jsonb := jsonb_build_object('hash',repeat('c',64));
  reconnected jsonb := jsonb_build_object('hash',repeat('d',64));
  fighter jsonb := '{"fighterId":"one"}';
  settings jsonb := '{"seconds":20,"rules":{"speed":3}}';
  rates jsonb := '{"weights":{"match":20,"win":5,"legendary":10,"rivalDifficulty":1,"lossLegendary":4,"lossRival":1}}';
  custom_rates jsonb := '{"weights":{"match":10,"win":3,"legendary":20,"rivalDifficulty":2,"lossLegendary":9,"lossRival":3}}';
  expected_wins integer := 1;
  zero_stats jsonb := '{"rank":0,"belt":0,"stripe":0,"match":0,"win":0,"traditional":0,"legendary":0,
    "rivalDifficulty":0,"lossTraditional":0,"lossLegendary":0,"lossRival":0,"rep":0,"learned":0,"mastered":0}';
  first_stats jsonb := zero_stats || '{"rank":6,"learned":4}'::jsonb;
  first_portrait jsonb := '{"look":"unreal","athleteFace":"dean","athleteHair":"360-waves",
    "athleteHairColor":"brown","athleteHairStyled":true,"athleteSkinTone":"#a86b4d",
    "athleteBeard":"stubble","athleteFacialHair":"stubble"}';
  move jsonb := '{"moveId":"hip-toss","order":[2,0,1],"elapsedMs":999999}';
  resolve_round jsonb := '{"state":{"exchange":1},"result":{"message":"exchange"}}';
  denied jsonb := '{"denied":true}';
  conflict jsonb := '{"error":"conflict"}';
  busy jsonb := '{"error":"busy"}';
  host_seat jsonb;
  match_ref jsonb;
  turn jsonb;
  result jsonb;
  other jsonb;
  game_id uuid;
  scenario text;
begin
  assert not exists (select from auth.users), 'Use an empty test database';
  assert has_function_privilege('service_role','public.jq_tournament(text,jsonb)','execute');
  assert not has_function_privilege('anon','public.jq_tournament(text,jsonb)','execute');
  assert not has_function_privilege('authenticated','public.jq_tournament(text,jsonb)','execute');
  assert not has_function_privilege('service_role','jq.tournament_player(uuid,text,boolean,jsonb)','execute');
  assert not has_function_privilege('service_role','jq.expire_tournaments()','execute');
  assert not has_function_privilege('service_role','jq.tournament_exit(uuid,boolean,boolean,boolean,timestamptz)','execute');
  assert not has_table_privilege('anon','jq.tournament_matches','select');
  assert not has_table_privilege('service_role','jq.tournament_available','select');
  assert not has_table_privilege('authenticated','jq.tournament_lobby','select');
  assert not has_table_privilege('service_role','jq.tournament_records','update');
  assert (select bool_and(relrowsecurity) from pg_class where oid in
    ('jq.tournament_matches'::regclass,'jq.tournament_lobby'::regclass,'jq.tournament_records'::regclass));

  insert into auth.users(id,email,created_at,email_confirmed_at)
    values (a,'a@test.invalid',now(),now()), (b,'b@test.invalid',now(),now()), (c,'c@test.invalid',now(),now());
  insert into jq.players(user_id,username,visibility,progress,score_stats)
    values (a,'Hidden One','hidden',
        '{"selectedFighterId":"one","fighters":[{"id":"one","name":"Hidden One","privateName":"Secret",
            "progress":{"hip-toss":12}},{"id":"two","name":"Other"}]}',
        '{"fighters":[{"fighterId":"two","character":"Other","rank":14,"rep":35,"portrait":{"athleteFace":"bruce"}},
          {"fighterId":"one","character":"Hidden One","rank":6,"learned":4,"profile":{"private":"Secret"},
           "portrait":{"id":"Secret"},"tournament":10,"tournamentPenalty":8}]}'),
      (b,'Player Two','username',
        '{"selectedFighterId":"one","fighters":[{"id":"one","name":"Player Two","progress":{"hip-toss":5}}]}',
        '{"fighters":[{"fighterId":"one","character":"Player Two","portrait":{"athleteFace":"tuya",
          "athleteHairStyled":false,"athleteSkinTone":null,"athleteFacialHair":null}}]}'),
      (c,'Player Three','email','{"selectedFighterId":"one","fighters":[{"id":"one","name":"Third"}]}',
        '{"fighters":[{"fighterId":"one","character":"Third","match":2,"win":1}]}');
  update jq.players set score_stats = jsonb_set(score_stats,'{fighters,1,portrait}',
    first_portrait || '{"id":"Secret","fighterId":"one","profile":{"note":"Secret"}}'::jsonb)
    where user_id = a;
  insert into jq.sessions(token_hash,user_id)
    values (host->>'hash',a),(guest->>'hash',b),(spectator->>'hash',c),(reconnected->>'hash',a);

  assert public.jq_tournament('status','{}') = denied;
  assert public.jq_tournament('enter','{"hash":"bad"}') = denied;
  update jq.players set locked = true where user_id = a;
  assert public.jq_tournament('status',host) = denied;
  update jq.players set locked = false where user_id = a;
  assert public.jq_tournament('status',host) - 'now' = '{"seat":null,"match":null,"lobby":[]}';
  assert public.jq_tournament('open',host) = '{"error":"missing"}';
  assert public.jq_tournament('enter',host || '{"fighterId":"two"}') = '{"error":"fighter"}';
  result := public.jq_tournament('enter',host || fighter);
  host_seat := jsonb_build_object('seat',result->'seat');
  assert result#>>'{lobby,0,status}' = 'waiting' and result->'seat' = result#>'{lobby,0,seat}';
  assert result#>>'{lobby,0,player,fighter,id}' = 'one' and result#>>'{lobby,0,player,character}' = 'Challenger';
  assert result#>'{lobby,0,player,portrait}' = first_portrait;
  assert position('Hidden One' in result::text) = 0 and position('Secret' in result::text) = 0;
  assert public.jq_tournament('open',host)#>>'{lobby,0,status}' = 'open';
  assert public.jq_tournament('join',host || host_seat || settings) = busy;
  assert public.jq_tournament('join',guest || host_seat || settings) = '{"error":"missing"}';
  other := public.jq_tournament('status',spectator);
  assert other->'seat' = 'null' and other#>>'{lobby,0,status}' = 'open';
  assert other#>'{lobby,0,player}' =
    '{"username":null,"character":"Challenger","wins":0,"losses":0,"penalties":0}'::jsonb
    || jsonb_build_object('stats',first_stats,'portrait',first_portrait);
  assert public.jq_tournament('cancel',host)#>>'{lobby,0,status}' = 'waiting';
  perform public.jq_tournament('enter',guest || fighter);
  result := public.jq_tournament('enter',spectator || fighter);
  -- The viewer's own record is Tournament-only, even with Academy matches.
  assert result->'lobby' @> '[{"player":{"character":"Third","fighter":{"id":"one"},"wins":0,"losses":0,
    "penalties":0,"stats":{"match":2,"win":1}}}]';
  assert public.jq_tournament('join',guest || host_seat || settings) = busy;
  result := public.jq_tournament('open',host);
  assert public.jq_tournament('join',guest || host_seat || settings) = busy, 'Canceled offers cannot be replayed';
  host_seat := jsonb_build_object('seat',result->'seat');
  perform public.jq_tournament('open',guest);
  assert public.jq_tournament('join',guest || host_seat || settings || '{"seconds":121}') = conflict;
  result := public.jq_tournament('join',guest || host_seat || settings);
  game_id := (result#>>'{match,id}')::uuid;
  match_ref := jsonb_build_object('matchId',game_id);
  turn := match_ref || '{"round":1}';
  assert result#>'{match,side}' = '1' and result#>'{match,moves}' = '[null,null]';
  assert result#>'{match,rules}' = settings->'rules' and result#>'{match,round}' = '1';
  assert (result#>>'{match,startsAt}')::bigint - (result->>'now')::bigint = 3000;
  assert (result#>>'{match,deadline}')::bigint - (result#>>'{match,startsAt}')::bigint = 20000;
  assert (select deadline = date_trunc('milliseconds',deadline)
    and starts_at = date_trunc('milliseconds',starts_at) from jq.tournament_matches where id = game_id);
  assert result#>>'{match,players,0,character}' = 'Challenger';
  assert result#>>'{match,players,1,username}' = 'Player Two';
  assert not exists (select from jsonb_array_elements(result#>'{match,players}') p
    where p ?| array['wins','losses','penalties','stats','portrait']);
  assert (select count(*) from jsonb_array_elements(result->'lobby') l where l->>'status' = 'playing') = 2;

  -- A rival or a different tab cannot take an occupied seat or address a
  -- private match by its ID. A fresh login for a participant can reconnect.
  assert public.jq_tournament('join',spectator || host_seat || settings) = busy;
  assert public.jq_tournament('join',reconnected || host_seat || settings) = busy;
  assert public.jq_tournament('dismiss',host || match_ref) = busy;
  assert public.jq_tournament('leave',host) = conflict;
  assert public.jq_tournament('submit',spectator || turn || move) = '{"error":"missing"}';
  assert public.jq_tournament('resolve',spectator || turn || resolve_round) = '{"error":"missing"}';
  other := public.jq_tournament('status',spectator);
  assert other->'match' = 'null' and position(game_id::text in other::text) = 0;
  assert position('@' in other::text) = 0 and position(a::text in other::text) = 0 and position(b::text in other::text) = 0;
  assert other->'lobby' @> '[
    {"status":"playing","player":{"username":"Player Two","character":"Player Two","wins":0,"losses":0}},
    {"status":"playing","player":{"username":null,"character":"Challenger","wins":0,"losses":0}}]';
  assert not exists (select from jsonb_array_elements(other->'lobby') l
    where l->'seat' <> other->'seat' and (l->'player') - array['username','character','wins','losses','penalties','stats','portrait'] <> '{}');
  -- Two accounts use the same fighter ID. The opponent's image matches the
  -- leaderboard, including a false styling flag and nullable appearance fields.
  assert (select l#>'{player,portrait}' from jsonb_array_elements(other->'lobby') l
    where l#>>'{player,username}' = 'Player Two') = public.jq_account('leaderboard',guest || rates)#>'{self,portrait}';
  assert public.jq_tournament('status',reconnected)#>'{match,side}' = '0';
  assert public.jq_tournament('submit',host || turn || move) = conflict;
  assert public.jq_tournament('resolve',guest || turn || resolve_round) = conflict;
  assert (select count(*) from jq.tournament_matches) = 1;

  -- Freeze the fighters, but do not keep publishing a username after opt-out.
  update jq.players set progress = '{"selectedFighterId":"two","fighters":[{"id":"two","name":"Other"},
    {"id":"one","name":"New","progress":{"hip-toss":1}}]}'
    where user_id = a;
  update jq.players set visibility = 'hidden' where user_id = b;
  result := public.jq_tournament('status',host);
  assert result#>>'{match,players,0,fighter,id}' = 'one' and result#>'{match,players,0,fighter,progress,hip-toss}' = '12';
  assert position('Player Two' in result::text) = 0 and position('Hidden One' in result::text) = 0;
  update jq.tournament_matches set starts_at = date_trunc('milliseconds',clock_timestamp()) - interval '1 second'
    where id = game_id;
  assert public.jq_tournament('submit',host || turn || move || '{"order":[-1]}') = conflict;
  result := public.jq_tournament('submit',host || turn || move);
  assert (result#>>'{match,moves,0,elapsedMs}')::integer between 1000 and 20000;
  assert result#>'{match,moves,0,order}' = move->'order' and result#>'{match,moves,1}' = 'null';
  assert public.jq_tournament('submit',reconnected || turn || move) = conflict;
  assert public.jq_tournament('resolve',host || turn || resolve_round) = conflict;
  perform public.jq_tournament('submit',guest || turn || move || '{"order":[]}');
  result := public.jq_tournament('resolve',host || turn || resolve_round);
  assert result#>'{match,round}' = '2' and result#>'{match,moves}' = '[null,null]';
  assert result#>'{match,state}' = resolve_round->'state' and result#>'{match,result}' = resolve_round->'result';
  assert (result#>>'{match,startsAt}')::bigint - (result->>'now')::bigint = 6000;
  assert public.jq_tournament('resolve',guest || turn || resolve_round) = conflict;
  assert public.jq_tournament('submit',host || turn || move) = conflict;
  assert not exists (select from jq.tournament_records);

  -- At the deadline a late move is rejected. Exactly one resolver can award
  -- a win and loss, independent of the current save or selected fighter.
  turn := match_ref || '{"round":2}';
  update jq.tournament_matches set starts_at = clock_timestamp() - interval '21 seconds',
    deadline = clock_timestamp() - interval '1 second' where id = game_id;
  assert public.jq_tournament('submit',guest || turn || move) = '{"error":"late"}';
  result := public.jq_tournament('resolve',guest || turn || resolve_round || '{"winner":0}');
  assert result#>'{match,finished}' = 'true' and result#>>'{match,reason}' = 'completed';
  assert result#>'{match,winner}' = '0';
  assert public.jq_tournament('resolve',host || turn || resolve_round || '{"winner":0}') = conflict;
  assert (select wins = 1 and losses = 0 from jq.tournament_records where user_id = a and fighter_id = 'one');
  assert (select wins = 0 and losses = 1 from jq.tournament_records where user_id = b and fighter_id = 'one');
  assert (select progress->>'selectedFighterId' = 'two' and version = 0 from jq.players where user_id = a);
  -- The seat stays with the fighter who played until the result is dismissed.
  other := public.jq_tournament('status',spectator);
  assert (select l->'player' from jsonb_array_elements(other->'lobby') l where l->'seat' = host_seat->'seat') =
    '{"username":null,"character":"Challenger","wins":1,"losses":0,"penalties":0}'::jsonb
    || jsonb_build_object('stats',first_stats,'portrait',first_portrait);
  assert other->'lobby' @> '[{"player":{"username":null,"character":"Challenger","wins":0,"losses":1}}]';
  assert position('Player Two' in other::text) = 0 and position('Hidden One' in other::text) = 0;
  assert public.jq_tournament('dismiss',host || match_ref)->'match' = 'null';
  assert public.jq_tournament('status',guest)#>'{match,winner}' = '0';
  perform public.jq_tournament('dismiss',guest || match_ref);
  perform public.jq_tournament('enter',host || '{"fighterId":"two"}');
  assert public.jq_tournament('status',spectator)->'lobby' @>
    '[{"status":"waiting","player":{"character":"Other","wins":0,"losses":0,"stats":{"rank":14,"rep":35},
      "portrait":{"athleteFace":"bruce"}}}]';

  foreach scenario in array array['draw','void','timeout','legacy','legacy-disconnect',
                                  'forfeit','disconnect','both','host-forfeit','host-disconnect'] loop
    result := public.jq_tournament('open',host);
    host_seat := jsonb_build_object('seat',result->'seat');
    result := public.jq_tournament('join',guest || host_seat || settings);
    game_id := (result#>>'{match,id}')::uuid;
    assert game_id is not null;
    assert public.jq_tournament('leave',guest || match_ref) = conflict;
    match_ref := jsonb_build_object('matchId',game_id);
    turn := match_ref || '{"round":1}';
    if scenario in ('legacy','legacy-disconnect') then
      update jq.tournament_matches set penalties_enabled = false where id = game_id;
      if scenario = 'legacy' then
        result := public.jq_tournament('leave',host || match_ref);
        assert result#>'{match,winner}' = '1';
      else
        update jq.tournament_lobby set seen_at = clock_timestamp() - interval '121 seconds' where user_id = a;
        result := public.jq_tournament('status',guest);
        assert result#>>'{match,reason}' = 'abandoned' and result#>'{match,winner}' = 'null';
      end if;
      assert result#>'{match,penaltiesEnabled}' = 'false' and result#>'{match,penalized}' = 'false';
      assert result#>'{match,state,exitWin}' is distinct from 'true'::jsonb;
      assert (select sum(penalties) = 0 from jq.tournament_records);
    elsif scenario = 'forfeit' then
      result := public.jq_tournament('leave',guest || match_ref);
      assert result#>'{match,penalized}' = 'true' and result#>>'{match,reason}' = 'forfeit';
      assert public.jq_tournament('leave',guest || match_ref)#>'{match,penalized}' = 'true';
      -- A concurrent timeout resolver that already chose this game must
      -- respect the finished marker, even if it saw a different seat leave.
      perform jq.tournament_exit(game_id, true, false, false, clock_timestamp());
      assert (select penalties = 1 from jq.tournament_records where user_id = b and fighter_id = 'one');
      result := public.jq_tournament('status',host);
      assert result#>>'{match,reason}' = 'forfeit' and result#>'{match,winner}' = '0';
      assert result#>'{match,penalized}' = 'false' and result#>'{match,state,exitWin}' = 'true';
      -- The second fighter wins even if the opponent leaves before the first move.
      result := public.jq_account('leaderboard',host || rates);
      assert result->'self' @> '{"score":118,"matches":1,"wins":1,"counts":{"tournament":1,"match":1,"win":1}}';
      result := public.jq_account('leaderboard',host || custom_rates);
      assert result->'self' @> '{"score":194,"matches":1,"wins":1}';
      result := public.jq_account('leaderboard',guest || rates);
      -- One ordinary loss and the retried forfeit are two record losses.
      -- Only the ordinary loss earns completion points and a loss bonus.
      assert result->'self' @> '{"score":0,"matches":2,"wins":0,
        "counts":{"match":1,"lossTournament":1,"tournamentPenalty":1}}';
      assert result#>'{roster,0}' @> (result->'self');
    elsif scenario = 'disconnect' then
      -- A missed heartbeat pauses an exchange even when the original timer
      -- expires. Returning just inside two minutes resumes with the same move.
      update jq.tournament_matches set starts_at = clock_timestamp() - interval '1 second',
        deadline = clock_timestamp() + interval '19 seconds' where id = game_id;
      perform public.jq_tournament('submit',host || turn || move);
      update jq.tournament_matches set starts_at = starts_at - interval '119 seconds',
        deadline = deadline - interval '119 seconds' where id = game_id;
      update jq.tournament_lobby set seen_at = clock_timestamp() - interval '119 seconds' where user_id = b;
      result := public.jq_tournament('status',host);
      assert result#>'{match,paused}' = 'true' and result#>'{match,finished}' = 'false';
      assert (result#>>'{match,disconnectAt}')::bigint - (result->>'now')::bigint between 0 and 1001;
      assert public.jq_tournament('resolve',host || turn || resolve_round) = conflict;
      result := public.jq_tournament('status',guest);
      assert result#>'{match,paused}' = 'false' and result#>'{match,moves,0,order}' = move->'order';
      assert (result#>>'{match,deadline}')::bigint > (result->>'now')::bigint;
      assert (select penalties = 1 from jq.tournament_records where user_id = b);
      assert (select wins = 1 from jq.tournament_records where user_id = a and fighter_id = 'two');

      update jq.tournament_lobby set seen_at = clock_timestamp() - interval '121 seconds' where user_id = b;
      result := public.jq_tournament('status',host);
      assert result#>>'{match,reason}' = 'abandoned' and result#>'{match,winner}' = '0';
      assert result#>'{match,state,exitWin}' = 'true';
      assert result#>'{match,penalized}' = 'false' and result#>'{match,disconnected}' = 'true';
      assert public.jq_tournament('status',guest)#>'{match,penalized}' = 'true';
      assert public.jq_tournament('resolve',host || turn || resolve_round || '{"winner":0}') = conflict;
      result := public.jq_account('leaderboard',host || rates);
      assert result->'self' @> '{"score":236,"matches":2,"wins":2,"counts":{"tournament":2}}';
      result := public.jq_account('leaderboard',guest || rates);
      assert result->'self' @> '{"score":-33,"matches":3,"wins":0,
        "counts":{"match":1,"lossTournament":1,"tournamentPenalty":2}}';
      assert (select penalties = 2 and losses = 1 from jq.tournament_records where user_id = b);
      assert (select sum(penalties) = 2 from jq.tournament_records);
    elsif scenario = 'both' then
      update jq.tournament_lobby set seen_at = clock_timestamp() - interval '121 seconds' where match_id = game_id;
      -- An unrelated leaderboard request settles unattended matches before it
      -- ranks the players. Repeated reads cannot apply the deduction again.
      result := public.jq_account('leaderboard',host || rates);
      assert result->'self' @> '{"score":203,"wins":2,"matches":3,
        "counts":{"match":2,"tournament":2,"tournamentPenalty":1}}';
      assert result#>'{leaders,0}' = result->'self';
      assert not (result#>'{self,counts}' ? 'lossTournament');
      perform jq.expire_tournaments();
      result := public.jq_account('leaderboard',guest || rates);
      assert result->'self' @> '{"score":-66,"wins":0,"matches":4,
        "counts":{"match":1,"lossTournament":1,"tournamentPenalty":3}}';
      result := public.jq_tournament('status',host);
      assert result#>'{match,penalized}' = 'true' and result#>'{match,winner}' = 'null';
      assert result#>'{match,state,exitWin}' is distinct from 'true'::jsonb;
      assert public.jq_tournament('status',guest)#>'{match,penalized}' = 'true';
      assert (select penalties = 1 from jq.tournament_records where user_id = a and fighter_id = 'two');
      assert (select penalties = 3 from jq.tournament_records where user_id = b);
    elsif scenario = 'host-forfeit' then
      result := public.jq_tournament('leave',host || match_ref);
      assert result#>'{match,winner}' = '1' and result#>'{match,penalized}' = 'true';
      -- A stale leave from the other browser cannot reverse a finished result.
      result := public.jq_tournament('leave',guest || match_ref);
      assert result#>'{match,penalized}' = 'false' and result#>'{match,state,exitWin}' = 'true';
      result := public.jq_account('leaderboard',host || rates);
      assert result->'self' @> '{"score":170,"wins":2,"matches":4,
        "counts":{"match":2,"tournament":2,"tournamentPenalty":2}}';
      assert (select wins = 1 and losses = 1 and penalties = 3 from jq.tournament_records where user_id = b);
      assert (select wins = 2 and penalties = 2 from jq.tournament_records where user_id = a and fighter_id = 'two');
    elsif scenario = 'host-disconnect' then
      -- The first leaderboard read must reflect the win even when neither
      -- player has polled the match since the host's grace period expired.
      update jq.tournament_lobby set seen_at = clock_timestamp() - interval '121 seconds' where user_id = a;
      result := public.jq_account('leaderboard',guest || rates);
      assert result->'self' @> '{"score":170,"wins":2,"matches":6,
        "counts":{"match":3,"tournament":2,"lossTournament":1,"tournamentPenalty":3}}';
      assert result#>'{leaders,0}' = result->'self';
      assert result#>'{roster,0}' @> (result->'self');
      perform jq.expire_tournaments();
      result := public.jq_account('leaderboard',guest || custom_rates);
      assert result->'self' @> '{"score":304,"wins":2,"matches":6}';
      result := public.jq_account('leaderboard',host || rates);
      assert result->'self' @> '{"score":137,"wins":2,"matches":5,
        "counts":{"match":2,"tournament":2,"tournamentPenalty":3}}';
      result := public.jq_tournament('status',guest);
      assert result#>'{match,winner}' = '1' and result#>'{match,state,exitWin}' = 'true';
      assert result#>'{match,disconnected}' = 'true' and result#>'{match,penalized}' = 'false';
      assert public.jq_tournament('status',host)#>'{match,penalized}' = 'true';
      assert (select wins = 2 and penalties = 3 from jq.tournament_records where user_id = a and fighter_id = 'two');
    elsif scenario = 'timeout' then
      update jq.tournament_matches set deadline = clock_timestamp() - interval '1 second' where id = game_id;
      result := public.jq_tournament('resolve',host || turn || resolve_round || '{"winner":1}');
      assert result#>>'{match,reason}' = 'abandoned' and result#>'{match,winner}' = 'null';
    else
      update jq.tournament_matches set starts_at = clock_timestamp() - interval '1 second' where id = game_id;
      perform public.jq_tournament('submit',host || turn || move);
      perform public.jq_tournament('submit',guest || turn || move);
      result := public.jq_tournament('resolve',host || turn || resolve_round ||
        jsonb_build_object('draw',true,'void',scenario = 'void'));
      assert result#>>'{match,reason}' = (case when scenario = 'void' then 'abandoned' else 'draw' end);
    end if;
    assert public.jq_tournament('dismiss',host || match_ref)->'match' = 'null';
    assert public.jq_tournament('dismiss',guest || match_ref)->'match' = 'null';
    if scenario = 'forfeit' then
      assert public.jq_tournament('status',spectator)->'lobby' @> '[
        {"player":{"character":"Other","wins":1,"losses":0}},
        {"player":{"character":"Challenger","wins":0,"losses":2,"penalties":1}}]';
    elsif scenario = 'disconnect' then
      assert public.jq_tournament('status',spectator)->'lobby' @> '[
        {"player":{"character":"Other","wins":2,"losses":0}},
        {"player":{"character":"Challenger","wins":0,"losses":3}}]';
    elsif scenario = 'both' then
      assert public.jq_tournament('status',spectator)->'lobby' @> '[
        {"player":{"character":"Other","wins":2,"losses":1,"penalties":1}},
        {"player":{"character":"Challenger","wins":0,"losses":4,"penalties":3}}]';
    end if;
    if scenario in ('forfeit','disconnect','host-forfeit','host-disconnect') then
      expected_wins := expected_wins + 1;
    end if;
    assert (select sum(wins) = expected_wins and sum(losses) = 1 from jq.tournament_records), scenario;
  end loop;

  -- An idle or revoked host must disappear even with another account session.
  host_seat := jsonb_build_object('seat',public.jq_tournament('open',host)->'seat');
  update jq.tournament_lobby set seen_at = clock_timestamp() - interval '90 seconds' where user_id = a;
  assert public.jq_tournament('join',guest || host_seat || settings) = busy;
  assert public.jq_tournament('status',host)->'seat' = host_seat->'seat';
  update jq.tournament_lobby set seen_at = clock_timestamp() - interval '121 seconds' where user_id = a;
  assert public.jq_tournament('join',guest || host_seat || settings) = busy;
  assert public.jq_tournament('status',host)->'seat' = 'null';
  perform public.jq_tournament('enter',host || '{"fighterId":"two"}');
  host_seat := jsonb_build_object('seat',public.jq_tournament('open',host)->'seat');
  delete from jq.sessions where token_hash = host->>'hash';
  assert public.jq_tournament('join',guest || host_seat || settings) = busy;
  assert public.jq_tournament('status',host) = denied;
  host := reconnected;
  assert public.jq_tournament('status',host)->'seat' = 'null';

  -- Switching fighters before pairing cancels the old offer. Deleting a
  -- participant mid-match voids the result and frees the obsolete seat.
  perform public.jq_tournament('enter',host || '{"fighterId":"two"}');
  host_seat := jsonb_build_object('seat',public.jq_tournament('open',host)->'seat');
  update jq.players set progress = jsonb_set(progress,'{selectedFighterId}','"one"') where user_id = a;
  assert public.jq_tournament('join',guest || host_seat || settings) = busy;
  assert public.jq_tournament('status',host)->'seat' = 'null';
  perform public.jq_tournament('enter',host || fighter);
  host_seat := jsonb_build_object('seat',public.jq_tournament('open',host)->'seat');
  result := public.jq_tournament('join',guest || host_seat || settings);
  -- Returning to fighter one restores its own record, even during play.
  other := public.jq_tournament('status',spectator);
  assert (select l->'player' from jsonb_array_elements(other->'lobby') l where l->'seat' = host_seat->'seat') =
    '{"username":null,"character":"Challenger","wins":1,"losses":0,"penalties":0}'::jsonb
    || jsonb_build_object('stats',first_stats,'portrait',first_portrait);
  assert other->'lobby' @> '[{"status":"playing","player":{"username":null,"character":"Challenger",
    "wins":2,"losses":4,"penalties":3,"stats":{"rank":0,"learned":0}}}]';
  assert not exists (select from jsonb_array_elements(result#>'{match,players}') p
    where p ?| array['wins','losses','penalties','stats','portrait']);
  match_ref := jsonb_build_object('matchId',result#>'{match,id}');
  update jq.players set progress = '{"selectedFighterId":"two","fighters":[{"id":"two","name":"Other"}]}'
    where user_id = a;
  assert public.jq_tournament('status',guest)#>>'{match,reason}' = 'abandoned';
  assert public.jq_tournament('dismiss',host || match_ref)->'seat' = 'null';
  assert public.jq_tournament('dismiss',guest || match_ref)->'match' = 'null';
  assert public.jq_tournament('enter',host || '{"fighterId":"two"}')->>'seat' is not null;

  host_seat := jsonb_build_object('seat',public.jq_tournament('open',host)->'seat');
  result := public.jq_tournament('join',guest || host_seat || settings);
  match_ref := jsonb_build_object('matchId',result#>'{match,id}');
  delete from jq.sessions where token_hash = guest->>'hash';
  -- Logout still allows a fresh login to resume within the two minutes.
  assert public.jq_tournament('status',host)#>'{match,finished}' = 'false';
  update jq.tournament_lobby set seen_at = clock_timestamp() - interval '121 seconds' where user_id = b;
  assert public.jq_tournament('status',host)#>>'{match,reason}' = 'abandoned';
  assert public.jq_tournament('dismiss',host || match_ref)->'match' = 'null';
  assert (select count(*) = 3 and sum(wins) = 6 and sum(losses) = 1 and sum(penalties) = 7 from jq.tournament_records);
  assert (select wins = 1 and losses = 0 and penalties = 0 from jq.tournament_records where user_id = a and fighter_id = 'one');
  assert (select wins = 3 and losses = 0 and penalties = 3 from jq.tournament_records where user_id = a and fighter_id = 'two');
  assert (select wins = 2 and losses = 1 and penalties = 4 from jq.tournament_records where user_id = b);
  -- The guest's expired session does not hide their record from public standings.
  result := public.jq_account('leaderboard',rates);
  assert result#>'{leaders,0}' @> '{"score":255,"matches":6,"wins":3,
    "counts":{"match":3,"tournament":3,"tournamentPenalty":3}}';
  assert result#>'{leaders,1}' @> '{"score":137,"matches":7,"wins":2,
    "counts":{"match":3,"tournament":2,"lossTournament":1,"tournamentPenalty":4}}';

  -- All and only the service scoring inputs survive. Nested or malformed
  -- counts cannot smuggle private fields into the lobby.
  first_stats := '{"rank":17,"belt":3,"stripe":14,"match":55,"win":28,"traditional":5,"legendary":4,
    "rivalDifficulty":7,"lossTraditional":8,"lossLegendary":9,"lossRival":11,"rep":300,"learned":25,"mastered":2}';
  update jq.players set score_stats = jsonb_build_object('fighters',jsonb_build_array(
    first_stats || '{"fighterId":"one","character":"Third","profile":{"id":"Secret"},"penalties":7}'::jsonb))
    where user_id = c;
  assert jq.tournament_player(c,'one',false) =
    '{"username":null,"character":"Third","wins":0,"losses":0,"penalties":0}'::jsonb
    || jsonb_build_object('stats',first_stats);
  update jq.players set score_stats = '{"fighters":[{"fighterId":"one","character":"Third",
    "portrait":{"athleteFace":{"id":"Secret"},"athleteHair":["fringe"],"athleteHairStyled":"true",
      "athleteSkinTone":"secret@test.invalid","athleteFacialHair":false,"athleteHairColor":7,
      "athleteBeard":{"profile":"Secret"},"look":["unreal"],"id":"Secret"},
    "rank":{"id":"Secret"},"win":-1,"rep":2.5,"match":"3","learned":null}]}' where user_id = c;
  assert jq.tournament_player(c,'one',false)->'stats' = zero_stats;
  assert not (jq.tournament_player(c,'one',false) ? 'portrait');
  update jq.players set score_stats = jsonb_set(score_stats,'{fighters,0,portrait}','["Secret"]') where user_id = c;
  assert not (jq.tournament_player(c,'one',false) ? 'portrait');
  update jq.players set score_stats = null where user_id = c;
  assert jq.tournament_player(c,'one',false)->'stats' = zero_stats;
  assert not (jq.tournament_player(c,'one',false) ? 'portrait');
  update jq.tournament_lobby set seen_at = clock_timestamp() - interval '121 seconds' where user_id = c;
  assert public.jq_tournament('status',spectator)->'seat' = 'null';
  delete from auth.users where id = a;
  assert not exists (select from jq.tournament_records where user_id = a);
  assert (select losses = 1 from jq.tournament_records where user_id = b);
end;
$test$;
rollback;
