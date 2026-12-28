-- Run after the leaderboard portraits migration in an empty, isolated database.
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
  saved jsonb := '{"version":0,"progress":{"fighters":[{"name":"Test"}]}}';
  champion_stats jsonb := '{"match":12,"win":5,"traditional":1,"rep":5,"learned":1,"stripe":4,"belt":1,
    "rank":4,"activeRank":3,"character":"Ace","portrait":{"look":"unreal","athleteFace":"dean"}}';
  profile jsonb;
  result jsonb;
begin
  assert not exists (select from auth.users), 'Use an empty test database';
  assert has_function_privilege('service_role', 'public.jq_game(text,jsonb)', 'execute');
  assert not has_function_privilege('anon', 'public.jq_game(text,jsonb)', 'execute');
  assert not has_function_privilege('authenticated', 'public.jq_game(text,jsonb)', 'execute');
  assert not has_function_privilege('service_role', 'jq.standings(jsonb,text)', 'execute');
  assert public.jq_game('leaderboard', board) = '{"leaders":[],"self":null}'::jsonb;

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
  assert public.jq_game('save', rookie_session || saved ||
    '{"stats":{"match":1,"win":1,"legendary":1,"rank":2,"character":"Rook"}}'::jsonb)
    = '{"version":1}'::jsonb;
  assert public.jq_game('save', champion_session || saved || jsonb_build_object('stats', champion_stats))
    = '{"version":1}'::jsonb;
  assert public.jq_game('save', rookie_session ||
    '{"version":0,"progress":{},"stats":{"match":99999}}'::jsonb) = '{"conflict":true}'::jsonb;
  assert public.jq_game('session', rookie_session)->'progress' = saved->'progress';

  -- Add ten eligible opponents and three ineligible high scorers.
  with opponents as (
    insert into auth.users(id, email, created_at, email_confirmed_at, deleted_at, raw_app_meta_data)
      select gen_random_uuid(), n::text || '@test.invalid', now(),
        case when n <> 12 then now() end, case when n = 13 then now() end,
        jsonb_build_object('must_change_password', n = 14)
      from generate_series(2, 14) n returning id, email
  )
  insert into jq.players(user_id, score_stats)
    select id, jsonb_build_object('match', split_part(email, '@', 1)::int, 'win', 0) from opponents;

  result := public.jq_game('leaderboard', board || rookie_session);
  assert result = jq.standings(weights, rookie_session->>'hash');
  assert jsonb_array_length(result->'leaders') = 10;
  assert result#>'{leaders,0}' = '{"place":1,"character":"Ace","name":null,"score":1190,
    "portrait":{"look":"unreal","athleteFace":"dean"},"belt":"white","stripes":3,"matches":12,"wins":5}'::jsonb;
  assert result#>>'{leaders,1,score}' = '220' and result#>>'{leaders,9,score}' = '60';
  assert result#>>'{self,place}' = '12' and result#>>'{self,score}' = '35';
  assert result#>>'{self,stripes}' = '2' and result#>>'{self,character}' = 'Rook';
  assert result#>'{self,portrait}' = 'null'::jsonb, 'legacy saves use the character fallback';
  assert public.jq_game('leaderboard', board)->'self' = 'null'::jsonb;
  assert position('@' in result::text) = 0;

  -- Weight changes reorder existing scores without another player save.
  result := public.jq_game('leaderboard', boosted || rookie_session);
  assert result->'self' = result#>'{leaders,0}' and result#>>'{self,score}' = '2025';
  assert public.jq_game('leaderboard', board)#>>'{leaders,0,character}' = 'Ace';

  -- Changing the selected fighter changes the public picture and belt, not the account score.
  champion_stats := champion_stats || '{"activeRank":4,"character":"Mira",
    "portrait":{"look":"unreal","athleteFace":"tuya"}}'::jsonb;
  assert public.jq_account('save', champion_session || saved ||
    jsonb_build_object('version', 1, 'stats', champion_stats)) = '{"version":2}'::jsonb;
  result := public.jq_account('leaderboard', board || champion_session);
  assert result->'self' = result#>'{leaders,0}';
  assert result#>>'{self,score}' = '1190' and result#>>'{self,character}' = 'Mira';
  assert result#>>'{self,belt}' = 'blue' and result#>>'{self,stripes}' = '0';
  assert result#>'{self,portrait}' = champion_stats->'portrait';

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
end;
$test$;

rollback;
