-- Run in an isolated database after the account and presence migrations.
begin;
set local plpgsql.check_asserts = on;

do $test$
declare
  first_id uuid := gen_random_uuid();
  second_id uuid := gen_random_uuid();
  first_tab jsonb := jsonb_build_object('tab',gen_random_uuid(),'hash',repeat('a',64));
  same_player jsonb := jsonb_build_object('tab',gen_random_uuid(),'hash',repeat('b',64));
  other_player jsonb := jsonb_build_object('tab',gen_random_uuid(),'hash',repeat('c',64));
  guest jsonb := jsonb_build_object('tab',gen_random_uuid());
  empty_list jsonb := '{"players":[],"guests":0}';
  denied jsonb := '{"denied":true}';
  result jsonb;
begin
  assert not exists (select from auth.users) and not exists (select from jq.presence),
    'Use an empty test database';
  assert has_function_privilege('service_role', 'public.jq_presence(text,jsonb)', 'execute');
  assert not has_function_privilege('anon', 'public.jq_presence(text,jsonb)', 'execute');
  assert not has_function_privilege('authenticated', 'public.jq_presence(text,jsonb)', 'execute');
  assert not has_table_privilege('anon', 'jq.presence', 'select');
  assert not has_table_privilege('authenticated', 'jq.presence', 'insert');
  assert not has_table_privilege('service_role', 'jq.presence_sessions', 'select');
  assert (select relrowsecurity from pg_class where oid = 'jq.presence'::regclass);

  insert into auth.users(id, email, created_at, email_confirmed_at)
    values (first_id, 'one@test.invalid', now(), now()), (second_id, 'two@test.invalid', now(), now());
  insert into jq.players(user_id, username, visibility)
    values (first_id, 'Player One', 'username'), (second_id, 'Never Share', 'hidden');
  insert into jq.sessions(token_hash, user_id)
    values (first_tab->>'hash', first_id), (same_player->>'hash', first_id), (other_player->>'hash', second_id);

  -- No activity is inferred from a valid login, a list request or invalid input.
  assert public.jq_presence('list', first_tab) = empty_list;
  assert public.jq_presence('join', '{"tab":"invalid"}') = denied;
  assert public.jq_presence('join', guest || '{"hash":null}') = denied;
  assert public.jq_presence('join', guest || '{"hash":"bad"}') = denied;
  assert not exists (select from jq.presence);
  assert public.jq_presence('join', guest || '{"name":"Fake","guests":8}') = '{"players":[],"guests":1}';
  assert public.jq_presence('join', guest) = '{"players":[],"guests":1}';
  assert public.jq_presence('join', first_tab || '{"name":"Fake"}') =
    '{"players":[{"name":"Player One","mine":true}],"guests":1}';
  assert public.jq_presence('join', same_player) =
    '{"players":[{"name":"Player One","mine":true}],"guests":1}';
  assert (select count(*) from jq.presence) = 3;
  assert (select bool_and(expires_at = statement_timestamp() + interval '150 seconds') from jq.presence);
  -- Background timers can run more than a minute apart. A delayed renewal
  -- should keep the same tab online without counting the player twice.
  update jq.presence set expires_at = expires_at - interval '70 seconds';
  assert public.jq_presence('list', '{}') =
    '{"players":[{"name":"Player One","mine":false}],"guests":1}';
  perform public.jq_presence('join', first_tab);
  assert (select expires_at = statement_timestamp() + interval '150 seconds'
    from jq.presence where tab_id = (first_tab->>'tab')::uuid);
  assert (select count(*) from jq.presence) = 3;

  -- A different session cannot take over or remove another tab.
  assert public.jq_presence('join', first_tab - 'hash') = denied;
  assert public.jq_presence('join', other_player || (guest - 'hash')) = denied;
  assert public.jq_presence('leave', other_player || (first_tab - 'hash')) = '{"ok":true}';
  assert public.jq_presence('leave', first_tab - 'hash') = '{"ok":true}';
  assert (select count(*) from jq.presence) = 3;
  assert public.jq_presence('leave', first_tab) = '{"ok":true}';
  assert public.jq_presence('list', '{}') =
    '{"players":[{"name":"Player One","mine":false}],"guests":1}';
  assert public.jq_presence('leave', guest) = '{"ok":true}';

  -- Missing saves, hidden names and email-sharing accounts have no private labels.
  assert public.jq_presence('join', other_player) =
    '{"players":[{"name":"Challenger","mine":true},{"name":"Player One","mine":false}],"guests":0}';
  update jq.players set progress = '{"selectedFighterId":"b","privateName":"Secret"}',
    score_stats = '{"fighters":[{"fighterId":"a","character":"Other"},{"fighterId":"b","character":"Shadow"}]}'
    where user_id = second_id;
  assert public.jq_presence('list', first_tab) =
    '{"players":[{"name":"Player One","mine":true},{"name":"Shadow","mine":false}],"guests":0}';
  update jq.players set visibility = 'email' where user_id = second_id;
  assert public.jq_presence('list', '{}') =
    '{"players":[{"name":"Player One","mine":false},{"name":"Shadow","mine":false}],"guests":0}';
  update jq.players set score_stats = '{"fighters":[{"fighterId":"b","character":"  never SHARE  "}]}'
    where user_id = second_id;
  assert public.jq_presence('list', '{}')#>>'{players,0,name}' = 'Challenger';
  update jq.players set score_stats = '{"fighters":[{"fighterId":"b","character":"two@test.invalid"}]}'
    where user_id = second_id;
  assert public.jq_presence('list', '{}')#>>'{players,0,name}' = 'Challenger';
  update jq.players set visibility = 'username', username = 'Public Now' where user_id = second_id;
  assert public.jq_presence('list', '{}')#>>'{players,1,name}' = 'Public Now';

  -- Expired entries disappear on read and are pruned by the next heartbeat.
  perform public.jq_presence('join', guest);
  update jq.presence set expires_at = statement_timestamp() - interval '1 second';
  assert public.jq_presence('list', '{}') = empty_list;
  assert (select count(*) from jq.presence) = 3;
  perform public.jq_presence('join', first_tab);
  assert (select count(*) from jq.presence) = 1;

  -- Revocation and eligibility changes take effect before the next heartbeat.
  update jq.sessions set expires_at = now() - interval '1 second' where user_id = first_id;
  assert public.jq_presence('list', '{}') = empty_list;
  assert public.jq_presence('join', first_tab) = denied;
  update jq.sessions set expires_at = now() + interval '1 hour' where user_id = first_id;
  update jq.players set locked = true where user_id = first_id;
  assert public.jq_presence('list', '{}') = empty_list;
  assert public.jq_presence('join', first_tab) = denied;
  update jq.players set locked = false, archived = true where user_id = first_id;
  assert public.jq_presence('list', '{}') = empty_list;
  assert public.jq_presence('join', first_tab) = denied;
  update jq.players set archived = false where user_id = first_id;
  update auth.users set raw_app_meta_data = '{"must_change_password":true}' where id = first_id;
  assert public.jq_presence('list', '{}') = empty_list;
  assert public.jq_presence('join', first_tab) = denied;
  update auth.users set raw_app_meta_data = '{}', email_confirmed_at = null where id = first_id;
  assert public.jq_presence('list', '{}') = empty_list;
  assert public.jq_presence('join', first_tab) = denied;
  update auth.users set email_confirmed_at = now(), deleted_at = now() where id = first_id;
  assert public.jq_presence('list', '{}') = empty_list;
  assert public.jq_presence('join', first_tab) = denied;
  update auth.users set deleted_at = null where id = first_id;
  assert public.jq_presence('list', '{}') <> empty_list;
  delete from jq.sessions where token_hash = first_tab->>'hash';
  assert public.jq_presence('list', first_tab) = denied;
  assert not exists (select from jq.presence);

  -- More than 25 unranked players with the same fallback label remain distinct.
  with new_users as (
    insert into auth.users(id, email, created_at, email_confirmed_at)
      select gen_random_uuid(), 'test' || n || '@test.invalid', now(), now() from generate_series(1,26) n
      returning id
  ), accounts as (
    insert into jq.players(user_id) select id from new_users returning user_id
  ), sessions as (
    insert into jq.sessions(token_hash, user_id)
      select lpad(to_hex(row_number() over ()),64,'0'), user_id from accounts returning token_hash
  )
  insert into jq.presence(tab_id, token_hash, expires_at)
    select gen_random_uuid(), token_hash, statement_timestamp() + interval '30 seconds' from sessions;
  result := public.jq_presence('list', '{}');
  assert jsonb_array_length(result->'players') = 26 and result->>'guests' = '0';
end;
$test$;
rollback;
