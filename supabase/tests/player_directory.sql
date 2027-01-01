-- Run against an empty, isolated database after all migrations.
begin;
set local plpgsql.check_asserts = on;
do $test$
declare
  first_page jsonb;
  next_page jsonb;
  found jsonb;
  named uuid := gen_random_uuid();
begin
  assert not exists (select from auth.users), 'Use an empty test database';
  assert not has_function_privilege('anon', 'public.jq_player_directory(jsonb)', 'execute');
  assert not has_function_privilege('authenticated', 'public.jq_player_directory(jsonb)', 'execute');
  assert has_function_privilege('service_role', 'public.jq_player_directory(jsonb)', 'execute');
  insert into auth.users(id, email, email_confirmed_at, created_at, raw_app_meta_data)
    select gen_random_uuid(), 'player' || lpad(n::text, 2, '0') || '@players.jiuquest.invalid',
      now(), now() + n * interval '1 minute', '{}'::jsonb from generate_series(1, 25) n;
  insert into auth.users(id, email, email_confirmed_at, created_at, raw_app_meta_data)
    values (named, 'zzz@example.invalid', now(), now(), '{}'),
           (gen_random_uuid(), 'bravo@example.invalid', null, now(), '{}');
  insert into jq.players(user_id, username) values (named, 'Alpha Bravo');
  first_page := public.jq_player_directory('{"page":1}');
  next_page := public.jq_player_directory('{"page":2}');
  assert first_page->>'total' = '27' and jsonb_array_length(first_page->'players') = 25;
  assert first_page#>>'{players,0,handle}' = 'Alpha Bravo';
  assert first_page#>>'{players,1,email}' = 'bravo@example.invalid';
  assert first_page#>>'{players,24,email}' = 'player23@players.jiuquest.invalid';
  assert next_page#>>'{players,0,email}' = 'player24@players.jiuquest.invalid';
  assert next_page#>>'{players,1,email}' = 'player25@players.jiuquest.invalid';
  assert jsonb_array_length(next_page->'players') = 2;
  found := public.jq_player_directory('{"page":1,"search":" BRaVo "}');
  assert found->>'total' = '2' and found#>>'{players,0,id}' = named::text;
  assert found#>>'{players,1,confirmed}' = 'false';
  assert not (found#>'{players,0}' ? 'sort_name');
  assert public.jq_player_directory('{"page":1,"search":"zzz@"}')#>>'{players,0,id}' = named::text;
  assert public.jq_player_directory('{"page":2,"search":"zzz@"}')->'players' = '[]'::jsonb;
end;
$test$;
rollback;
