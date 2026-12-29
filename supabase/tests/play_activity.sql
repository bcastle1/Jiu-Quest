-- Run only in an isolated database after the account and play migrations.
begin;
set local plpgsql.check_asserts = on;

do $test$
declare
  player uuid := gen_random_uuid();
  tester uuid := gen_random_uuid();
  guest uuid := gen_random_uuid();
  started uuid := gen_random_uuid();
  won uuid := gen_random_uuid();
  at_join timestamptz := now() - interval '90 days';
  at_win timestamptz := now() - interval '5 days';
  at_pass timestamptz := now() - interval '2 days';
  base jsonb := '{"build":"development","test":false,"country":"US","region":"UT"}';
  regular jsonb := base || jsonb_build_object('hash', repeat('a',64));
  company jsonb := base || jsonb_build_object('hash', repeat('b',64));
  visitor jsonb := base || jsonb_build_object('guestId', guest);
  start_event jsonb := regular || jsonb_build_object('eventId',started,'kind','match_start','mode','traditional');
  win jsonb := '{"kind":"match_complete","result":"win"}';
  pass jsonb := '{"kind":"training_complete","result":"pass","technique":"armbar"}';
  filter_player jsonb := jsonb_build_object('userId', player, 'days', 1);
  flag jsonb := jsonb_build_object('id',tester);
  result jsonb;
  rec jsonb;
begin
  assert not exists (select from auth.users) and not exists (select from jq.play_events),
    'Use an empty test database';
  assert has_function_privilege('service_role', 'public.jq_play_activity(text,jsonb)', 'execute');
  assert not has_function_privilege('anon', 'public.jq_play_activity(text,jsonb)', 'execute');
  assert not has_function_privilege('authenticated', 'public.jq_play_activity(text,jsonb)', 'execute');
  assert not has_table_privilege('anon', 'jq.play_events', 'select');
  assert not has_table_privilege('authenticated', 'jq.play_accounts', 'select');
  assert not has_table_privilege('service_role', 'jq.play_flags', 'update');
  assert (select bool_and(relrowsecurity) from pg_class
    where oid in ('jq.play_events'::regclass, 'jq.play_flags'::regclass));

  insert into auth.users (id, email, created_at, email_confirmed_at)
    values (player, player::text || '@test.invalid', at_join, at_join),
           (tester, tester::text || '@BrocoTech.ai', at_join, at_join);
  insert into jq.players(user_id, username) values (player, 'Player One'), (tester, 'Tester One');
  insert into jq.sessions(token_hash, user_id) values (regular->>'hash', player), (company->>'hash', tester);

  -- The directory shows default classifications even before gameplay.
  result := public.jq_play_activity('admin-play-flags', jsonb_build_object('ids',jsonb_build_array(player,tester)));
  assert result->'flags' @> jsonb_build_array(flag || '{"internal":true}'::jsonb,
    jsonb_build_object('id',player,'internal',false));
  assert public.jq_play_activity('admin-play-classify', jsonb_build_object('id',guest,'internal',true)) = '{"denied":true}';
  assert public.jq_play_activity('admin-play-history','{}')->'events' = '[]';
  assert public.jq_play_activity('admin-play-history','{}')->'summary' =
    '{"accounts":0,"guests":0,"matches":0,"training":0}';

  -- Invalid authentication must never produce a guest event.
  assert public.jq_play_activity('play-event',start_event || jsonb_build_object('guestId',guest)) = '{"denied":true}';
  assert public.jq_play_activity('play-event',start_event - 'hash') = '{"denied":true}';
  assert public.jq_play_activity('play-event',start_event || '{"hash":"unknown"}'::jsonb) = '{"denied":true}';
  update jq.sessions set expires_at = now() - interval '1 second' where user_id = player;
  assert public.jq_play_activity('play-event',start_event) = '{"denied":true}';
  update jq.sessions set expires_at = now() + interval '1 hour' where user_id = player;
  update jq.players set locked = true where user_id = player;
  assert public.jq_play_activity('play-event',start_event) = '{"denied":true}';
  update jq.players set locked = false, archived = true where user_id = player;
  assert public.jq_play_activity('play-event',start_event) = '{"denied":true}';
  update jq.players set archived = false where user_id = player;
  update auth.users set raw_app_meta_data = '{"must_change_password":true}' where id = player;
  assert public.jq_play_activity('play-event',start_event) = '{"denied":true}';
  update auth.users set raw_app_meta_data = '{}', email_confirmed_at = null where id = player;
  assert public.jq_play_activity('play-event',start_event) = '{"denied":true}';
  update auth.users set email_confirmed_at = at_join where id = player;
  assert not exists (select from jq.play_events);

  -- Clock, authenticated identity and original payload survive forged fields and retries.
  assert public.jq_play_activity('play-event',start_event || jsonb_build_object(
    'userId',tester,'at',at_join,'ip','192.0.2.1')) = '{"ok":true}';
  assert public.jq_play_activity('play-event',start_event || '{"region":"HI"}'::jsonb) = '{"ok":true}';
  result := public.jq_play_activity('admin-play-history','{}');
  rec := result#>'{events,0}';
  assert result->>'total' = '1' and rec->>'userId' = player::text and rec->>'username' = 'Player One';
  assert rec->>'country' = 'US' and rec->>'region' = 'UT' and rec->>'mode' = 'traditional';
  assert (rec->>'at')::timestamptz >= now() and (rec->>'registeredAt')::timestamptz = at_join;
  assert rec->'firstMatchAt' = 'null' and rec->'firstTrainingAt' = 'null' and rec->'guestId' = 'null';
  assert not (rec ?| array['email','ip','hash']) and result#>>'{summary,matches}' = '0';

  perform public.jq_play_activity('play-event',regular || win || jsonb_build_object('eventId',won));
  perform public.jq_play_activity('play-event',regular || pass || jsonb_build_object('eventId',gen_random_uuid()));
  update jq.play_events set recorded_at = at_win where event_id = won;
  update jq.play_events set recorded_at = at_pass where kind = 'training_complete';
  perform public.jq_play_activity('play-event',regular || pass ||
    jsonb_build_object('eventId',gen_random_uuid(),'result','fail'));
  perform public.jq_play_activity('play-event',regular || win ||
    jsonb_build_object('eventId',gen_random_uuid(),'test',true));
  update jq.play_events set recorded_at = now() - interval '10 days' where test;
  perform public.jq_play_activity('play-event',company || win || jsonb_build_object('eventId',gen_random_uuid()));
  perform public.jq_play_activity('play-event',(visitor - 'region' - 'country') || win ||
    jsonb_build_object('eventId',gen_random_uuid(),'result','loss'));
  perform public.jq_play_activity('play-event',visitor || pass ||
    jsonb_build_object('eventId',gen_random_uuid(),'test',true));

  result := public.jq_play_activity('admin-play-history',filter_player);
  assert result->>'total' = '2' and result#>>'{summary,training}' = '0';
  assert (result#>>'{events,0,firstMatchAt}')::timestamptz = at_win;
  assert (result#>>'{events,0,firstTrainingAt}')::timestamptz = at_pass;
  result := public.jq_play_activity('admin-play-history','{"identity":"guest"}');
  rec := result#>'{events,0}';
  assert result->>'total' = '1' and rec->>'guestId' = guest::text and rec->>'result' = 'loss';
  assert rec->'userId' = 'null' and rec->'country' = 'null' and rec->'registeredAt' = 'null';
  assert rec->'accountInternal' = 'null' and rec->'firstTrainingAt' = 'null';
  result := public.jq_play_activity('admin-play-history','{}');
  assert result->>'total' = '5' and result->'summary' = '{"accounts":1,"guests":1,"matches":2,"training":1}';
  result := public.jq_play_activity('admin-play-history','{"audience":"tests"}');
  assert result->>'total' = '3' and result->'summary' = '{"accounts":2,"guests":1,"matches":2,"training":1}';
  result := public.jq_play_activity('admin-play-history','{"audience":"all","identity":"account"}');
  assert result->>'total' = '6';

  -- Classification is retroactive, while the explicit test session stays a test.
  assert public.jq_play_activity('admin-play-classify',flag || '{"internal":false}'::jsonb) = '{"ok":true}';
  assert public.jq_play_activity('admin-play-history','{}')->>'total' = '6';
  perform public.jq_play_activity('admin-play-classify',jsonb_build_object('id',player,'internal',true));
  assert public.jq_play_activity('admin-play-history',filter_player)->>'total' = '0';
  perform public.jq_play_activity('admin-play-classify',jsonb_build_object('id',player,'internal',false));
  assert public.jq_play_activity('admin-play-history','{"audience":"tests"}')->>'total' = '2';

  -- Hide expired rows immediately. The next valid write removes them physically.
  update jq.play_events set recorded_at = now() - interval '366 days' where event_id = won;
  assert public.jq_play_activity('admin-play-history',filter_player)#>'{events,0,firstMatchAt}' = 'null';
  perform public.jq_play_activity('play-event',visitor || win ||
    jsonb_build_object('eventId',gen_random_uuid())) from generate_series(1,25);
  assert not exists (select from jq.play_events where event_id = won);
  result := public.jq_play_activity('admin-play-history','{"identity":"guest","page":1}');
  assert result->>'total' = '26' and jsonb_array_length(result->'events') = 25;
  result := public.jq_play_activity('admin-play-history','{"identity":"guest","page":2}');
  assert result->>'total' = '26' and jsonb_array_length(result->'events') = 1 and result#>>'{events,0,result}' = 'loss';

  -- Keep uncertain locations separate. The 25 Utah games still fill one page
  -- after newer games arrive in other locations.
  perform public.jq_play_activity('play-event',(visitor - 'region') || win ||
    jsonb_build_object('eventId',gen_random_uuid()));
  perform public.jq_play_activity('play-event',visitor || win ||
    jsonb_build_object('eventId',gen_random_uuid(),'country','XX'));
  perform public.jq_play_activity('play-event',visitor || win ||
    jsonb_build_object('eventId',gen_random_uuid(),'region','VA','result','loss'));
  perform public.jq_play_activity('play-event',(regular - 'region') || pass ||
    jsonb_build_object('eventId',gen_random_uuid(),'country','CA'));
  perform public.jq_play_activity('play-event',regular || pass ||
    jsonb_build_object('eventId',gen_random_uuid(),'region','ID','result','fail'));
  perform public.jq_play_activity('play-event',visitor || win ||
    jsonb_build_object('eventId',gen_random_uuid(),'region','VA','test',true));
  result := public.jq_play_activity('admin-play-history','{"location":"utah","identity":"guest","activity":"matches"}');
  assert result->>'total' = '25' and jsonb_array_length(result->'events') = 25;
  result := public.jq_play_activity('admin-play-history','{"location":"unknown"}');
  assert result->>'total' = '3' and result->'summary' = '{"accounts":0,"guests":1,"matches":3,"training":0}';
  result := public.jq_play_activity('admin-play-history','{"location":"outside-utah","activity":"matches"}');
  assert result->>'total' = '1' and result#>>'{events,0,region}' = 'VA';
  assert result->'summary' = '{"accounts":0,"guests":1,"matches":1,"training":0}';
  result := public.jq_play_activity('admin-play-history','{"location":"outside-utah","activity":"training"}');
  assert result->>'total' = '1' and result#>>'{events,0,country}' = 'CA';
  assert result->'summary' = '{"accounts":1,"guests":0,"matches":0,"training":1}';
  assert (result#>>'{events,0,firstTrainingAt}')::timestamptz = at_pass;
  result := public.jq_play_activity('admin-play-history','{"location":"outside-utah","audience":"tests"}');
  assert result->>'total' = '1' and result#>'{events,0,internal}' = 'true';

  delete from auth.users where id = player;
  assert not exists (select from jq.play_events where user_id = player);
  assert not exists (select from jq.play_flags where user_id = player);
  assert exists (select from jq.play_events where user_id = tester);
  assert exists (select from jq.play_events where guest_id = guest);
end;
$test$;
rollback;
