-- Run after the score breakdown migration in an empty, isolated database.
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
  weights jsonb := '{"match":20,"win":5,"traditional":5,"legendary":10,
                     "rep":1,"learned":15,"mastered":30,"stripe":100,"belt":500}';
  board jsonb := jsonb_build_object('weights', weights);
  boosted jsonb := jsonb_set(board, '{weights,legendary}', '2000');
  zeroes jsonb := '{"belt":0,"stripe":0,"match":0,"win":0,"traditional":0,"legendary":0,
                    "rep":0,"learned":0,"mastered":0}';
  saved jsonb := '{"version":0,"progress":{"selectedFighterId":"shared-id","fighters":[{"id":"shared-id","name":"Rook"}]},
    "stats":{"fighters":[{"fighterId":"shared-id","match":1,"win":1,"legendary":1,"rank":0,"character":"Rook"}]}}';
  champion_save jsonb := '{"version":0,"progress":{"selectedFighterId":"shared-id","fighters":[
    {"id":"shared-id","name":"Ace"},{"id":"second","name":"Ace"},{"id":"third","name":"Mira"},
    {"id":"fourth","name":"Rook"},{"id":"fifth","name":"Rook"},{"id":"sixth","name":"Fresh"}]},
    "stats":{"fighters":[
      {"fighterId":"shared-id","match":12,"win":5,"traditional":1,"rep":5,"learned":1,"stripe":4,"belt":1,
        "privateNote":"private-marker","counts":{"privateNote":"private-marker","win":99999},
        "rank":4,"character":"Ace","portrait":{"look":"unreal","athleteFace":"dean"}},
      {"fighterId":"second","match":1,"win":0,"stripe":3,"rank":3,"character":"Ace",
        "portrait":{"look":"unreal","athleteFace":"tuya"}},
      {"fighterId":"third","match":8,"win":1,"rep":55,"learned":1,"mastered":1,"rank":0,"character":"Mira"},
      {"fighterId":"fourth","match":13,"win":0,"rank":0,"character":"Rook"},
      {"fighterId":"fifth","match":13,"win":0,"rank":0,"character":"Rook"},
      {"fighterId":"sixth","match":0,"win":0,"rank":0,"character":"Fresh"}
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
  assert result#>>'{user,username}' = 'Rookie';
  result := public.jq_game('login', champion_session ||
    jsonb_build_object('valid', true, 'email', address, 'id', champion));
  assert result#>>'{user,visibility}' = 'hidden';

  -- Save updates both the roster and scoring inputs. A stale write updates neither.
  assert public.jq_game('save', rookie_session || saved) = '{"version":1}'::jsonb;
  assert public.jq_game('save', champion_session || champion_save) = '{"version":1}'::jsonb;
  assert public.jq_game('save', rookie_session || champion_save) = '{"conflict":true}'::jsonb;
  assert public.jq_game('session', rookie_session)->'progress' = saved->'progress';

  -- Five fighters from one account occupy five places, including two tied
  -- fighters with the same name. The unscored fighter stays private.
  result := public.jq_account('leaderboard', board || champion_session);
  assert jsonb_array_length(result->'leaders') = 6;
  assert result->'self' = result#>'{leaders,0}';
  assert result#>'{leaders,0}' = '{"place":1,"character":"Ace","name":null,"score":1190,
    "counts":{"belt":1,"stripe":4,"match":12,"win":5,"traditional":1,"legendary":0,"rep":5,"learned":1,"mastered":0},
    "portrait":{"look":"unreal","athleteFace":"dean"},"belt":"blue","stripes":0,"matches":12,"wins":5}'::jsonb;
  assert result#>>'{leaders,1,character}' = 'Ace' and result#>>'{leaders,1,score}' = '320';
  assert result#>>'{leaders,1,belt}' = 'white' and result#>>'{leaders,1,stripes}' = '3';
  assert result#>>'{leaders,1,portrait,athleteFace}' = 'tuya';
  assert result#>>'{leaders,2,score}' = '265';
  assert result#>>'{leaders,3,character}' = 'Rook' and result#>>'{leaders,4,character}' = 'Rook';
  assert result#>>'{leaders,3,score}' = '260' and result#>>'{leaders,4,score}' = '260';
  assert result#>>'{leaders,5,score}' = '35';
  mine := result->'roster';
  assert jsonb_array_length(mine) = 6;
  -- Every view uses the same public counters. Adding weighted counts must
  -- reproduce the displayed score, even when saved fields were absent.
  assert position('private-marker' in result::text) = 0;
  for entry in select value from jsonb_array_elements((result->'leaders') || mine || jsonb_build_array(result->'self')) loop
    assert (select count(*) from jsonb_object_keys(entry->'counts')) = 9;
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

  -- Add ten eligible opponents and three ineligible high scorers.
  with opponents as (
    insert into auth.users(id, email, created_at, email_confirmed_at, deleted_at, raw_app_meta_data)
      select gen_random_uuid(), n::text || '@test.invalid', now(),
        case when n <> 12 then now() end, case when n = 13 then now() end,
        jsonb_build_object('must_change_password', n = 14)
      from generate_series(2, 14) n returning id, email
  )
  insert into jq.players(user_id, score_stats)
    select id, jsonb_build_object('fighters', jsonb_build_array(jsonb_build_object(
      'fighterId', 'shared-id', 'character', 'Opponent', 'rank', 0,
      'match', split_part(email, '@', 1)::int, 'win', 0))) from opponents;

  result := public.jq_game('leaderboard', board || rookie_session);
  assert result = jq.standings(weights, rookie_session->>'hash');
  leaders := result->'leaders';
  assert jsonb_array_length(leaders) = 10;
  assert not exists (select from jsonb_array_elements(leaders) with ordinality f(entry, n)
    where (f.entry->>'place')::integer is distinct from n);
  assert result#>>'{leaders,5,score}' = '220' and result#>>'{leaders,9,score}' = '140';
  assert result#>>'{self,place}' = '16' and result#>>'{self,score}' = '35';
  assert result#>'{self,counts}' = zeroes || '{"match":1,"win":1,"legendary":1}'::jsonb;
  assert result#>'{roster,0,counts}' = result#>'{self,counts}';
  assert result#>>'{self,character}' = 'Rook' and result#>'{self,portrait}' = 'null'::jsonb;
  assert jsonb_array_length(result->'roster') = 1;
  assert result#>>'{roster,0,fighterId}' = 'shared-id' and result#>>'{roster,0,place}' = '16';
  assert position('@' in result::text) = 0;
  result := public.jq_game('leaderboard', board);
  assert result->'self' = 'null'::jsonb and result->'roster' = '[]'::jsonb;
  assert result->'leaders' = leaders;
  assert not exists (select from jsonb_array_elements(leaders) f where
    f - array['place','character','name','score','portrait','belt','stripes','matches','wins','counts'] <> '{}'::jsonb);
  assert position(champion::text in result::text) = 0 and position('shared-id' in result::text) = 0;

  -- Weight changes reorder existing scores without another player save.
  result := public.jq_game('leaderboard', boosted || rookie_session);
  assert result->'self' = result#>'{leaders,0}' and result#>>'{self,score}' = '2025';
  assert result#>'{self,counts}' = zeroes || '{"match":1,"win":1,"legendary":1}'::jsonb;
  assert public.jq_game('leaderboard', board)#>>'{leaders,0,character}' = 'Ace';

  -- Selecting a fighter changes only the personal view.
  champion_save := jsonb_set(champion_save, '{progress,selectedFighterId}', '"second"');
  assert public.jq_account('save', champion_session || champion_save || '{"version":1}'::jsonb) = '{"version":2}'::jsonb;
  result := public.jq_account('leaderboard', board || champion_session);
  assert result->'leaders' = leaders and result->'self' = leaders->1;
  assert exists (select from jsonb_array_elements(result->'roster') f
    where f->>'fighterId' = 'second' and f->'active' = 'true'::jsonb);

  -- Clearing the selected record leaves its personal row unranked. Deleting
  -- a different fighter removes only that entry and closes the gap in places.
  champion_save := jsonb_set(champion_save, '{stats,fighters,1}',
    '{"fighterId":"second","character":"Ace","match":0,"win":0,"rank":0,"portrait":{"athleteFace":"tuya"}}');
  assert public.jq_account('save', champion_session || champion_save || '{"version":2}'::jsonb) = '{"version":3}'::jsonb;
  result := public.jq_account('leaderboard', board || champion_session);
  assert result#>'{self,place}' = 'null'::jsonb and result#>>'{self,score}' = '0';
  assert result#>'{self,counts}' = zeroes;
  assert result#>>'{self,portrait,athleteFace}' = 'tuya' and jsonb_array_length(result->'roster') = 6;
  assert result#>'{leaders,0}' = leaders->0 and result#>>'{leaders,1,score}' = '265';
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
  assert not exists (select from jsonb_array_elements(result->'leaders') f where f->>'character' <> 'Opponent');
  assert public.jq_game('profile', profile) = '{"denied":true}'::jsonb;
  assert public.jq_game('admin-restore', jsonb_build_object('id', champion)) = '{"ok":true}'::jsonb;
  assert public.jq_game('leaderboard', board)#>>'{leaders,0,score}' = '1190';

  -- A renamed account can only be deleted under its current identity.
  assert public.jq_game('admin-archive', jsonb_build_object('id', rookie)) = '{"ok":true}'::jsonb;
  assert public.jq_game('admin-delete', jsonb_build_object('id', rookie, 'confirm', private_alias))
    = '{"denied":true}'::jsonb;
  assert public.jq_game('admin-delete', jsonb_build_object('id', rookie, 'confirm', 'mathero@players.jiuquest.invalid'))
    = '{"ok":true}'::jsonb;
  assert public.jq_game('lookup', '{"username":"MatHero"}')->'email' = 'null'::jsonb;
  assert public.jq_game('leaderboard', boosted)#>>'{leaders,0,score}' = '1190';
end;
$test$;

rollback;
