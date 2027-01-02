-- Run after the leaderboard roster limit migration in an empty, isolated database.
begin;
set local plpgsql.check_asserts = on;

do $test$
declare
  rookie uuid := gen_random_uuid();
  champion uuid := gen_random_uuid();
  private_alias text := 'rookie@players.jiuquest.invalid';
  address text := champion::text || '@test.invalid';
  rookie_session jsonb := jsonb_build_object('hash', repeat(md5(rookie::text), 2));
  champion_session jsonb := jsonb_build_object('hash', repeat(md5(champion::text), 2));
  weights jsonb := '{"match":20,"win":5,"traditional":5,"legendary":10,"rivalDifficulty":2,
                     "lossTraditional":2,"lossLegendary":4,"lossRival":1,
                     "rep":1,"learned":15,"mastered":30,"stripe":100,"belt":500,"maxFightersPerAccount":6}';
  board jsonb := jsonb_build_object('weights', weights);
  default_board jsonb := board #- '{weights,maxFightersPerAccount}';
  one_per_account jsonb := jsonb_set(board, '{weights,maxFightersPerAccount}', '1');
  boosted jsonb := jsonb_set(board, '{weights,legendary}', '2000');
  zeroes jsonb := '{"belt":0,"stripe":0,"match":0,"win":0,"traditional":0,"legendary":0,"rivalDifficulty":0,
                    "lossTraditional":0,"lossLegendary":0,"lossRival":0,
                    "rep":0,"learned":0,"mastered":0}';
  saved jsonb := '{"version":0,"progress":{"selectedFighterId":"shared-id","fighters":[{"id":"shared-id","name":"Rook"}]},
    "stats":{"fighters":[{"fighterId":"shared-id","match":1,"win":1,"legendary":1,"rank":0,"character":"Rook",
      "profile":{"giTop":"#151922","giPants":"#7f8794","emblem":"wave","cleanReps":8,"techniques":{"hip-toss":8}}}]}}';
  champion_save jsonb := '{"version":0,"progress":{"selectedFighterId":"shared-id","fighters":[
    {"id":"shared-id","name":"Ace","progress":{"raw-private-marker":32}},{"id":"second","name":"Ace"},{"id":"third","name":"Mira"},
    {"id":"fourth","name":"Rook"},{"id":"fifth","name":"Rook"},{"id":"sixth","name":"Fresh"}]},
    "stats":{"fighters":[
      {"fighterId":"shared-id","match":12,"win":5,"traditional":1,"rep":5,"learned":1,"stripe":3,"belt":1,
        "privateNote":"private-marker","counts":{"privateNote":"private-marker","win":99999},
        "profile":{"giTop":"#112a58","giPants":"#f8fbff","emblem":"lion","cleanReps":65,
          "fighterId":"shared-id","email":"hidden@test.invalid","progress":{"private-marker":7},
          "techniques":{"hip-toss":5,"trap-roll-escape":50,"triangle-choke":4,"elevator-sweep":51,
            "americana-armlock":"10","double-ankle-sweep":5.5,"private@hidden.invalid":10,"data":{"private-marker":10}}},
        "rank":5,"character":"Ace","portrait":{"look":"unreal","athleteFace":"dean"}},
      {"fighterId":"second","match":4,"win":0,"stripe":3,"rank":3,"character":"Ace",
        "lossTraditional":1,"lossLegendary":2,"lossRival":13,"lossHistory":[{"name":"private-marker","difficulty":98}],
        "profile":{"giTop":"#b61f2b","giPants":"#151922","emblem":"star","cleanReps":49,"techniques":{"triangle-choke":49}},
        "portrait":{"look":"unreal","athleteFace":"tuya"}},
      {"fighterId":"third","match":8,"win":1,"rep":55,"learned":1,"mastered":1,"rank":0,"character":"Mira",
        "rivalDifficulty":4,"rivalHistory":[{"name":"private-marker","difficulty":98}]},
      {"fighterId":"fourth","match":13,"win":0,"rank":0,"character":"Rook",
        "profile":{"giTop":"#151922","giPants":"#f8fbff","emblem":"wave","cleanReps":11,"techniques":{"hip-toss":11}}},
      {"fighterId":"fifth","match":13,"win":0,"rank":0,"character":"Rook",
        "profile":{"giTop":"#f8fbff","giPants":"#151922","emblem":"star","cleanReps":12,"techniques":{"guillotine-choke":12}}},
      {"fighterId":"sixth","match":0,"win":0,"rank":0,"character":"Fresh",
        "profile":{"giTop":"private-marker","giPants":{"key":"private-marker"},"emblem":"private-marker",
          "cleanReps":-1,"techniques":["private-marker"]}}
    ]}}';
  profile jsonb;
  result jsonb;
  leaders jsonb;
  mine jsonb;
  entry jsonb;
begin
  assert not exists (select from auth.users), 'Use an empty test database';
  assert has_function_privilege('service_role', 'public.jq_game(text,jsonb)', 'execute');
  assert not has_function_privilege('anon', 'public.jq_game(text,jsonb)', 'execute');
  assert not has_function_privilege('authenticated', 'public.jq_game(text,jsonb)', 'execute');
  assert not has_function_privilege('service_role', 'jq.standings(jsonb,text)', 'execute');
  assert public.jq_game('leaderboard', board) = '{"leaders":[],"self":null,"roster":[]}'::jsonb;

  insert into auth.users(id, email, email_confirmed_at, created_at, raw_app_meta_data)
    values (rookie, private_alias, now(), now(), '{"username":"Rookie"}'),
           (champion, address, now(), now(), '{}');
  result := public.jq_game('login', rookie_session ||
    jsonb_build_object('valid', true, 'email', private_alias, 'id', rookie));
  assert result#>>'{user,username}' = 'Rookie' and result#>>'{user,visibility}' = 'username';
  result := public.jq_game('login', champion_session ||
    jsonb_build_object('valid', true, 'email', address, 'id', champion));
  -- An email-first player shares no account details until they have a username.
  assert result#>>'{user,visibility}' = 'username' and result#>'{user,username}' = 'null'::jsonb;

  -- Save updates both the roster and scoring inputs. A stale write updates neither.
  assert public.jq_game('save', rookie_session || saved) = '{"version":1}'::jsonb;
  assert public.jq_game('save', champion_session || champion_save) = '{"version":1}'::jsonb;
  assert public.jq_game('save', rookie_session || champion_save) = '{"conflict":true}'::jsonb;
  assert public.jq_game('session', rookie_session)->'progress' = saved->'progress';

  -- The default takes two individual fighters per account even if two share
  -- a character name or different accounts use the same fighter ID.
  result := public.jq_account('leaderboard', default_board || champion_session);
  assert result = public.jq_account('leaderboard', jsonb_set(board, '{weights,maxFightersPerAccount}', '2') || champion_session);
  assert jsonb_array_length(result->'leaders') = 3 and jsonb_array_length(result->'roster') = 6;
  assert result#>>'{leaders,0,score}' = '1090' and result#>>'{leaders,1,score}' = '403';
  assert result#>>'{leaders,2,name}' = 'Rookie' and result#>>'{leaders,2,place}' = '3';
  assert result#>>'{roster,2,character}' = 'Mira' and result#>>'{roster,2,score}' = '273';
  assert result#>'{roster,2,place}' = 'null'::jsonb and result#>'{roster,2,name}' = 'null'::jsonb;
  assert (select count(f->>'place') from jsonb_array_elements(result->'roster') f) = 2;
  for entry in select value from jsonb_array_elements('[null, 0, -1, 1.5, 26, 1000000000000, "3", true, [], {}]') loop
    assert result = public.jq_account('leaderboard',
      jsonb_set(board, '{weights,maxFightersPerAccount}', entry) || champion_session);
  end loop;

  -- The same tiebreaks decide the last available slot and the public order.
  -- For equal scores, wins and matches, "fifth" precedes "fourth" by ID.
  result := public.jq_account('leaderboard', jsonb_set(board, '{weights,maxFightersPerAccount}', '4') || champion_session);
  assert result#>>'{roster,3,fighterId}' = 'fifth' and result#>>'{roster,3,place}' = '4';
  assert result#>>'{roster,4,fighterId}' = 'fourth' and result#>'{roster,4,place}' = 'null'::jsonb;
  assert result#>'{leaders,3,profile}' = champion_save#>'{stats,fighters,4,profile}';
  assert result#>>'{leaders,4,name}' = 'Rookie';

  -- At a cap of six, five positive scores qualify. The unscored fighter stays private.
  result := public.jq_account('leaderboard', board || champion_session);
  assert result = public.jq_account('leaderboard', jsonb_set(board, '{weights,maxFightersPerAccount}', '25') || champion_session);
  assert jsonb_array_length(result->'leaders') = 6;
  assert result->'self' = result#>'{leaders,0}';
  assert result#>'{leaders,0}' = '{"place":1,"character":"Ace","name":null,"score":1090,"online":false,
    "counts":{"belt":1,"stripe":3,"match":12,"win":5,"traditional":1,"legendary":0,"rivalDifficulty":0,
              "lossTraditional":0,"lossLegendary":0,"lossRival":0,
              "rep":5,"learned":1,"mastered":0},
    "profile":{"giTop":"#112a58","giPants":"#f8fbff","emblem":"lion","cleanReps":65,
               "techniques":{"hip-toss":5,"trap-roll-escape":50}},
    "portrait":{"look":"unreal","athleteFace":"dean"},"belt":"blue","stripes":0,"matches":12,"wins":5}'::jsonb;
  -- Four losses at difficulties 20, 42, 65 and 98 earn 0 + 2 + 4 + 7 rival credits.
  assert result#>>'{leaders,1,character}' = 'Ace' and result#>>'{leaders,1,score}' = '403';
  assert result#>'{leaders,1,counts}' = zeroes || '{"match":4,"stripe":3,"lossTraditional":1,"lossLegendary":2,"lossRival":13}'::jsonb;
  assert result#>>'{leaders,1,belt}' = 'white' and result#>>'{leaders,1,stripes}' = '3';
  assert result#>>'{leaders,1,portrait,athleteFace}' = 'tuya';
  assert result#>'{leaders,1,profile}' = champion_save#>'{stats,fighters,1,profile}';
  assert result#>>'{leaders,2,score}' = '273' and result#>'{leaders,2,profile}' = 'null'::jsonb;
  assert result#>>'{leaders,2,counts,rivalDifficulty}' = '4';
  assert result#>>'{self,counts,rivalDifficulty}' = '0', 'old wins have no rival difficulty data';
  assert result#>>'{leaders,3,character}' = 'Rook' and result#>>'{leaders,4,character}' = 'Rook';
  assert result#>>'{leaders,3,score}' = '260' and result#>>'{leaders,4,score}' = '260';
  assert result#>>'{leaders,5,score}' = '35' and result#>>'{leaders,5,name}' = 'Rookie';
  assert position(address in result::text) = 0;
  mine := result->'roster';
  assert jsonb_array_length(mine) = 6;
  -- Names and scores can both tie. Each roster ID must still map to its
  -- own public profile via the fighter's individual place.
  for entry in select value from jsonb_array_elements(mine) where value->>'fighterId' in ('fourth','fifth') loop
    assert entry->'profile' = (result->'leaders'->((entry->>'place')::int - 1))->'profile';
    assert entry->'profile' = (select f->'profile' from jsonb_array_elements(champion_save#>'{stats,fighters}') f
      where f->>'fighterId' = entry->>'fighterId');
  end loop;
  assert result#>'{leaders,3,profile}' <> result#>'{leaders,4,profile}';
  assert exists (select from jsonb_array_elements(mine) f where f->>'fighterId' = 'sixth'
    and f->'profile' = '{"giTop":null,"giPants":null,"emblem":null,"cleanReps":0,"techniques":{}}'::jsonb);
  -- Every view uses the same public counters. Adding weighted counts must
  -- reproduce the displayed score, even when saved fields were absent.
  assert position('private-marker' in result::text) = 0;
  for entry in select value from jsonb_array_elements((result->'leaders') || mine || jsonb_build_array(result->'self')) loop
    assert entry->'profile' = 'null'::jsonb or
      (entry->'profile') - array['giTop','giPants','emblem','cleanReps','techniques'] = '{}'::jsonb;
    assert (select count(*) from jsonb_object_keys(entry->'counts')) = 13;
    assert not exists (select from jsonb_each(entry->'counts') c
      where not (zeroes ? c.key) or jsonb_typeof(c.value) <> 'number' or c.value::text !~ '^[0-9]+$');
    assert (select sum(c.value::bigint * (weights->>c.key)::bigint) from jsonb_each_text(entry->'counts') c)
      = (entry->>'score')::bigint;
  end loop;
  assert (select count(*) from jsonb_array_elements(mine) f where f->'active' = 'true'::jsonb) = 1;
  assert exists (select from jsonb_array_elements(mine) f where f->>'fighterId' = 'shared-id'
    and f->'active' = 'true'::jsonb and f - 'fighterId' - 'active' = result->'self');
  assert exists (select from jsonb_array_elements(mine) f where f->>'fighterId' = 'sixth'
    and f->'place' = 'null'::jsonb and f->>'score' = '0' and f->'active' = 'false'::jsonb and f->'counts' = zeroes);
  assert (select count(distinct f->>'place') from jsonb_array_elements(mine) f) = 5;

  -- Legacy settings and zeroed bonuses agree. Existing win scores stay intact.
  result := public.jq_account('leaderboard', jsonb_build_object('weights',
    weights - array['lossTraditional','lossLegendary','lossRival']) || champion_session);
  assert result#>>'{leaders,1,score}' = '380' and result#>>'{leaders,1,counts,lossRival}' = '13';
  assert result#>>'{leaders,0,score}' = '1090' and result#>>'{leaders,2,score}' = '273';
  assert result = public.jq_account('leaderboard', jsonb_build_object('weights',
    weights || '{"lossTraditional":0,"lossLegendary":0,"lossRival":0}'::jsonb) || champion_session);
  assert public.jq_game('leaderboard', jsonb_set(board, '{weights,lossTraditional}', '0'))#>>'{leaders,1,score}' = '401';
  assert public.jq_game('leaderboard', jsonb_set(board, '{weights,lossLegendary}', '0'))#>>'{leaders,1,score}' = '395';

  -- Increasing the loss bonus puts the second Ace ahead of the first.
  result := public.jq_account('leaderboard', jsonb_set(board, '{weights,lossRival}', '100') || champion_session);
  assert result#>>'{leaders,0,score}' = '1690' and result#>>'{leaders,0,wins}' = '0';
  assert result#>>'{roster,0,fighterId}' = 'second' and result#>'{roster,0,counts}' = result#>'{leaders,0,counts}';
  assert result#>>'{self,place}' = '2' and result#>>'{self,score}' = '1090';
  assert position('private-marker' in result::text) = 0 and position(address in result::text) = 0;

  -- Only Mira earned rival win credits. Disabling this weight leaves her other
  -- points intact. Raising it moves her above Ace without changing either save.
  result := public.jq_account('leaderboard', jsonb_set(board, '{weights,rivalDifficulty}', '0') || champion_session);
  assert result#>>'{leaders,2,score}' = '265' and result#>>'{leaders,2,counts,rivalDifficulty}' = '4';
  assert result = public.jq_account('leaderboard', (board #- '{weights,rivalDifficulty}') || champion_session);
  result := public.jq_account('leaderboard', jsonb_set(board, '{weights,rivalDifficulty}', '300') || champion_session);
  assert result#>>'{leaders,0,character}' = 'Mira' and result#>>'{leaders,0,score}' = '1465';
  assert result#>>'{self,place}' = '2' and result#>>'{self,score}' = '1090';
  assert result#>'{self,profile}' = mine#>'{0,profile}';
  assert (select count(*) from jsonb_array_elements(result->'roster') f
    where f#>>'{counts,rivalDifficulty}' <> '0') = 1;
  assert exists (select from jsonb_array_elements(result->'roster') f where f->>'fighterId' = 'third'
    and f#>>'{counts,rivalDifficulty}' = '4' and f->>'place' = '1');
  assert position('private-marker' in result::text) = 0 and position(address in result::text) = 0;

  -- Ten eligible opponents, three ineligible high scorers and ninety
  -- lower-ranked opponents who opted into email display for the top 10.
  with opponents as (
    insert into auth.users(id, email, created_at, email_confirmed_at, deleted_at, raw_app_meta_data)
      select gen_random_uuid(), n::text || '@test.invalid', now(),
        case when n <> 12 then now() end, case when n = 13 then now() end,
        jsonb_build_object('must_change_password', n = 14)
      from generate_series(2, 104) n returning id, split_part(email, '@', 1)::int as n
  )
  insert into jq.players(user_id, username, visibility, score_stats)
    select id, 'Player ' || n, case when n > 14 then 'email' else 'hidden' end,
      jsonb_build_object('fighters', jsonb_build_array(jsonb_build_object(
      'fighterId', 'shared-id', 'character', 'Opponent', 'rank', 0,
      'profile', jsonb_build_object('cleanReps', case when n > 14 then 2 else n end),
      'match', case when n > 14 then 2 else n end, 'win', 0))) from opponents;

  result := public.jq_game('leaderboard', board || rookie_session);
  assert result = jq.standings(weights, rookie_session->>'hash');
  leaders := result->'leaders';
  assert jsonb_array_length(leaders) = 100;
  assert result#>>'{leaders,99,score}' = '40' and result#>'{leaders,99,name}' = 'null'::jsonb;
  assert not exists (select from jsonb_array_elements(leaders) with ordinality f(entry, n)
    where (f.entry->>'place')::integer is distinct from n);
  assert result#>>'{leaders,5,score}' = '220' and result#>>'{leaders,9,score}' = '140';
  assert result#>>'{leaders,5,profile,cleanReps}' = '11';
  assert not exists (select from jsonb_array_elements(leaders) f where f->>'character' = 'Opponent'
    and (f#>>'{profile,cleanReps}')::int >= 12), 'ineligible accounts must not expose a profile';
  assert result#>>'{self,place}' = '106' and result#>>'{self,score}' = '35';
  assert result#>'{self,name}' = 'null'::jsonb and result#>'{roster,0,name}' = 'null'::jsonb;
  assert result#>'{self,profile}' = saved#>'{stats,fighters,0,profile}';
  assert result#>'{roster,0,profile}' = result#>'{self,profile}';
  assert result#>'{self,counts}' = zeroes || '{"match":1,"win":1,"legendary":1}'::jsonb;
  assert result#>'{roster,0,counts}' = result#>'{self,counts}';
  assert result#>>'{self,character}' = 'Rook' and result#>'{self,portrait}' = 'null'::jsonb;
  assert jsonb_array_length(result->'roster') = 1;
  assert result#>>'{roster,0,fighterId}' = 'shared-id' and result#>>'{roster,0,place}' = '106';
  assert position('@' in result::text) = 0;
  result := public.jq_game('leaderboard', board);
  assert result->'self' = 'null'::jsonb and result->'roster' = '[]'::jsonb;
  assert result->'leaders' = leaders;
  assert result#>>'{leaders,1,counts,lossRival}' = '13' and position('private-marker' in result::text) = 0;
  assert not exists (select from jsonb_array_elements(leaders) f where
    f - array['place','character','name','score','portrait','profile','belt','stripes','matches','wins','counts','online'] <> '{}'::jsonb);
  assert position(champion::text in result::text) = 0 and position('shared-id' in result::text) = 0;

  -- Apply the cap before the top 100 cutoff. The next eligible opponents
  -- fill the vacated places, including when the requester is a guest.
  result := public.jq_account('leaderboard', default_board || rookie_session);
  assert jsonb_array_length(result->'leaders') = 100 and result#>>'{self,place}' = '103';
  assert result->'leaders' = public.jq_account('leaderboard', default_board)->'leaders';
  assert (select count(*) from jsonb_array_elements(result->'leaders') f where f->>'character' = 'Opponent') = 98;
  assert not exists (select from jsonb_array_elements(result->'leaders') with ordinality f(entry, n)
    where (f.entry->>'place')::integer is distinct from n);
  assert position('Mira' in (result->'leaders')::text) = 0 and position('shared-id' in (result->'leaders')::text) = 0;
  result := public.jq_account('leaderboard', one_per_account || rookie_session);
  assert jsonb_array_length(result->'leaders') = 100 and result#>>'{self,place}' = '102';
  assert result#>>'{leaders,1,score}' = '220' and result#>>'{leaders,99,place}' = '100';

  -- No hidden names or opted-in email addresses below the top 10.
  -- Switching those same opponents to username sharing fills every place
  -- through #25, without exposing the lower-ranked rookie.
  assert not exists (select from jsonb_array_elements(leaders) f
    where (f->>'place')::int > 10 and f->'name' is distinct from 'null'::jsonb);
  update jq.players set visibility = 'username' where username like 'Player %';
  leaders := public.jq_game('leaderboard', board)->'leaders';
  assert jsonb_array_length(leaders) = 100;
  assert not exists (select from jsonb_array_elements(leaders) f
    where (f->>'place')::int > 25 and f->'name' is distinct from 'null'::jsonb);
  assert (select count(distinct f->>'name') from jsonb_array_elements(leaders) f
    where (f->>'place')::int between 11 and 25 and f->>'name' like 'Player %') = 15;
  assert position('Rookie' in leaders::text) = 0;

  -- Weight changes reorder existing scores without another player save.
  result := public.jq_game('leaderboard', boosted || rookie_session);
  assert result->'self' = result#>'{leaders,0}' and result#>>'{self,score}' = '2025';
  assert result#>'{leaders,0,profile}' = saved#>'{stats,fighters,0,profile}';
  assert result#>'{self,counts}' = zeroes || '{"match":1,"win":1,"legendary":1}'::jsonb;
  assert public.jq_game('leaderboard', board)#>>'{leaders,0,character}' = 'Ace';

  -- Selecting a fighter changes only the personal view.
  champion_save := jsonb_set(champion_save, '{progress,selectedFighterId}', '"second"');
  assert public.jq_account('save', champion_session || champion_save || '{"version":1}'::jsonb) = '{"version":2}'::jsonb;
  result := public.jq_account('leaderboard', board || champion_session);
  assert result->'leaders' = leaders and result->'self' = leaders->1;
  assert result#>>'{self,counts,lossRival}' = '13';
  assert exists (select from jsonb_array_elements(result->'roster') f
    where f->>'fighterId' = 'second' and f->'active' = 'true'::jsonb);

  -- A selected fighter outside the cap still has a private score, profile
  -- and breakdown. A weight change can put that fighter first immediately.
  result := public.jq_account('leaderboard', one_per_account || champion_session);
  assert result->'leaders' = public.jq_account('leaderboard', one_per_account)->'leaders';
  assert result#>'{self,place}' = 'null'::jsonb and result#>>'{self,score}' = '403';
  assert result#>'{self,profile}' = leaders#>'{1,profile}' and result#>'{self,counts}' = leaders#>'{1,counts}';
  result := public.jq_account('leaderboard', jsonb_set(one_per_account, '{weights,lossRival}', '100') || champion_session);
  assert result->'self' = result#>'{leaders,0}' and result#>>'{self,score}' = '1690';
  assert result#>'{roster,1,place}' = 'null'::jsonb and result#>>'{roster,1,score}' = '1090';

  -- Clearing the selected record leaves its personal row unranked. Deleting
  -- a different fighter removes only that entry and closes the gap in places.
  champion_save := jsonb_set(champion_save, '{stats,fighters,1}',
    '{"fighterId":"second","character":"Ace","match":0,"win":0,"rank":0,"portrait":{"athleteFace":"tuya"}}');
  assert public.jq_account('save', champion_session || champion_save || '{"version":2}'::jsonb) = '{"version":3}'::jsonb;
  result := public.jq_account('leaderboard', board || champion_session);
  assert result#>'{self,place}' = 'null'::jsonb and result#>>'{self,score}' = '0';
  assert result#>'{self,counts}' = zeroes;
  assert result#>'{self,profile}' = 'null'::jsonb;
  assert result#>>'{self,portrait,athleteFace}' = 'tuya' and jsonb_array_length(result->'roster') = 6;
  assert result#>'{leaders,0}' = leaders->0 and result#>>'{leaders,1,score}' = '273';
  assert result#>>'{leaders,2,score}' = '260' and result#>>'{leaders,3,score}' = '260';
  champion_save := champion_save #- '{progress,fighters,2}' #- '{stats,fighters,2}';
  assert public.jq_account('save', champion_session || champion_save || '{"version":3}'::jsonb) = '{"version":4}'::jsonb;
  result := public.jq_account('leaderboard', board || champion_session);
  assert jsonb_array_length(result->'roster') = 5 and position('Mira' in result::text) = 0;
  assert result#>>'{leaders,1,score}' = '260' and result#>>'{leaders,2,score}' = '260';

  -- Renaming changes lookup and the public label, never the internal login address.
  profile := rookie_session || '{"previous":"Rookie","username":"MatHero","visibility":"username"}'::jsonb;
  assert public.jq_game('profile', profile)#>>'{user,username}' = 'MatHero';
  assert public.jq_game('profile', profile) = '{"conflict":true}'::jsonb;
  assert public.jq_game('lookup', '{"username":"MATHERO"}')->>'email' = private_alias;
  assert public.jq_game('lookup', '{"username":"rookie"}')->'email' = 'null'::jsonb;
  assert public.jq_game('leaderboard', boosted)#>>'{leaders,0,name}' = 'MatHero';
  assert public.jq_game('admin-list', '{"page":1,"search":"mathero"}')#>>'{players,0,id}' = rookie::text;
  assert public.jq_game('profile', champion_session ||
    '{"previous":"","username":"mathero","visibility":"username"}'::jsonb) = '{"taken":true}'::jsonb;
  assert public.jq_game('profile', profile ||
    '{"previous":"MatHero","visibility":"email","confirmEmail":true}'::jsonb) = '{"conflict":true}'::jsonb;

  -- Explicitly hiding a username takes effect even when the name is unchanged.
  profile := rookie_session || '{"previous":"MatHero","username":"MatHero","visibility":"hidden"}'::jsonb;
  assert public.jq_account('profile', profile)#>>'{user,visibility}' = 'hidden';
  assert public.jq_account('leaderboard', boosted)#>'{leaders,0,name}' = 'null'::jsonb;

  -- Only an explicitly confirmed real email can become public. Hiding it is immediate.
  profile := champion_session || '{"previous":"","username":"TopPlayer","visibility":"email"}'::jsonb;
  assert public.jq_game('profile', profile) = '{"conflict":true}'::jsonb;
  assert public.jq_game('profile', profile || '{"confirmEmail":true}'::jsonb)#>>'{user,visibility}' = 'email';
  assert public.jq_game('leaderboard', board)#>>'{leaders,0,name}' = address;
  assert public.jq_game('lookup', '{"username":"topplayer"}')->>'email' = address;
  profile := profile || '{"previous":"TopPlayer","visibility":"hidden"}'::jsonb;
  assert public.jq_game('profile', profile)#>>'{user,visibility}' = 'hidden';
  result := public.jq_game('leaderboard', board);
  assert result#>'{leaders,0,name}' = 'null'::jsonb and position(address in result::text) = 0;

  assert public.jq_game('admin-archive', jsonb_build_object('id', champion)) = '{"ok":true}'::jsonb;
  result := public.jq_game('leaderboard', board || champion_session);
  assert result->'self' = 'null'::jsonb and result#>>'{leaders,0,score}' = '220';
  assert result->'roster' = '[]'::jsonb;
  assert position('trap-roll-escape' in result::text) = 0;
  assert not exists (select from jsonb_array_elements(result->'leaders') f where f->>'character' <> 'Opponent');
  assert public.jq_game('profile', profile) = '{"denied":true}'::jsonb;
  assert public.jq_game('admin-restore', jsonb_build_object('id', champion)) = '{"ok":true}'::jsonb;
  assert public.jq_game('leaderboard', board)#>>'{leaders,0,score}' = '1090';

  -- A renamed account can only be deleted under its current identity.
  assert public.jq_game('admin-archive', jsonb_build_object('id', rookie)) = '{"ok":true}'::jsonb;
  assert public.jq_game('admin-delete', jsonb_build_object('id', rookie, 'confirm', private_alias))
    = '{"denied":true}'::jsonb;
  assert public.jq_game('admin-delete', jsonb_build_object('id', rookie, 'confirm', 'mathero@players.jiuquest.invalid'))
    = '{"ok":true}'::jsonb;
  assert public.jq_game('lookup', '{"username":"MatHero"}')->'email' = 'null'::jsonb;
  assert public.jq_game('leaderboard', boosted)#>>'{leaders,0,score}' = '1090';

  -- Each new belt resets the displayed stripes, independent of score credits.
  for n in 0..20 loop
    update jq.players set score_stats = jsonb_set(score_stats, '{fighters,0,rank}', to_jsonb(n))
      where user_id = champion;
    entry := public.jq_game('leaderboard', board)#>'{leaders,0}';
    assert entry->>'belt' = (array['white','blue','purple','brown','black'])[1 + n / 5];
    assert (entry->>'stripes')::integer = n % 5;
  end loop;
end;
$test$;

rollback;
