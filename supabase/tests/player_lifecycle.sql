-- Run after both account migrations in an isolated test database.
-- Only generated fixtures are targeted. Roll back the entire test.
begin;
set local plpgsql.check_asserts = on;

do $test$
declare
  player uuid := gen_random_uuid();
  invite uuid := gen_random_uuid();
  email text := player::text || '@test.invalid';
  invited_email text := invite::text || '@test.invalid';
  target jsonb := jsonb_build_object('id', player);
  pending jsonb := jsonb_build_object('id', invite);
  first_session jsonb := jsonb_build_object('hash', repeat(md5(player::text), 2));
  next_session jsonb := jsonb_build_object('hash', repeat(md5(invite::text), 2));
  login jsonb := target || jsonb_build_object('email', email, 'valid', true);
  saved jsonb := '{"fighters":[{"name":"Test fighter"}]}';
  result jsonb;
begin
  assert has_function_privilege('service_role', 'public.jq_player(text,jsonb)', 'execute');
  assert not has_function_privilege('anon', 'public.jq_player(text,jsonb)', 'execute');
  assert not has_function_privilege('authenticated', 'public.jq_player(text,jsonb)', 'execute');
  insert into auth.users(id, email, email_confirmed_at, created_at)
    values (player, email, now(), now()), (invite, invited_email, null, now());

  -- An invitation can be archived before the first sign-in.
  result := public.jq_player('admin-list', jsonb_build_object('page', 1, 'search', invited_email));
  assert result#>'{players,0,archived}' = 'false'::jsonb;
  assert public.jq_player('admin-archive', pending) = '{"ok":true}'::jsonb;
  assert public.jq_player('admin-reset', pending) = '{"denied":true}'::jsonb;

  -- More than a page of partial matches cannot conceal an exact invite.
  insert into auth.users(id, email, created_at)
    select gen_random_uuid(), n::text || invited_email, now() + n * interval '1 minute'
      from generate_series(1, 26) as n;
  result := public.jq_player('admin-list', jsonb_build_object('page', 1, 'search', upper(invited_email)));
  assert result->>'total' = '27' and result#>>'{players,0,id}' = invite::text;
  assert result#>'{players,0,archived}' = 'true'::jsonb;
  result := public.jq_player('admin-list', jsonb_build_object('page', 2, 'search', invited_email));
  assert jsonb_array_length(result->'players') = 2;
  assert result#>>'{players,0,email}' = '2' || invited_email;
  result := public.jq_player('admin-list', '{"page":1,"search":""}');
  assert result#>>'{players,0,email}' = '26' || invited_email;

  result := public.jq_player('login', login || first_session);
  assert result#>>'{user,id}' = player::text;
  assert public.jq_player('save', first_session || jsonb_build_object('version', 0, 'progress', saved))
    = '{"version":1}'::jsonb;
  assert public.jq_player('admin-delete', target || jsonb_build_object('confirm', email))
    = '{"denied":true}'::jsonb;
  assert public.jq_player('admin-archive', target) = '{"ok":true}'::jsonb;
  assert public.jq_player('admin-archive', target) = '{"ok":true}'::jsonb;
  result := public.jq_player('admin-list', jsonb_build_object('page', 1, 'search', email));
  assert result#>'{players,0,archived}' = 'true'::jsonb;
  assert not exists (select from jq.sessions where user_id = player);
  assert public.jq_player('session', first_session) = '{"denied":true}'::jsonb;
  assert public.jq_player('login', login || next_session) = '{"denied":true}'::jsonb;
  assert public.jq_player('save', first_session || '{"version":1,"progress":{}}'::jsonb)
    = '{"denied":true}'::jsonb;
  assert public.jq_player('admin-restore', target) = '{"ok":true}'::jsonb;
  assert public.jq_player('session', first_session) = '{"denied":true}'::jsonb;
  result := public.jq_player('login', login || next_session);
  assert result->'progress' = saved and result->>'version' = '1';

  -- Archive and restore must leave an independent login lock in place.
  update jq.players set locked = true, failed_attempts = 7 where user_id = player;
  perform public.jq_player('admin-archive', target);
  assert public.jq_player('admin-unlock', target) = '{"denied":true}'::jsonb;
  assert public.jq_player('password-reset', target) = '{"denied":true}'::jsonb;
  perform public.jq_player('admin-restore', target);
  assert public.jq_player('login', login || next_session) = '{"denied":true}'::jsonb;
  assert exists (select from jq.players where user_id = player and locked and failed_attempts = 7);
  perform public.jq_player('admin-unlock', target);
  assert public.jq_player('login', login || next_session)->'progress' = saved;

  perform public.jq_player('admin-archive', target);
  assert public.jq_player('admin-delete', target) = '{"denied":true}'::jsonb;
  assert public.jq_player('admin-delete', target || jsonb_build_object('confirm', invited_email))
    = '{"denied":true}'::jsonb;
  assert public.jq_player('admin-delete', target || jsonb_build_object('confirm', upper(email)))
    = '{"denied":true}'::jsonb;
  assert public.jq_player('admin-delete', target || jsonb_build_object('confirm', email))
    = '{"ok":true}'::jsonb;
  assert not exists (select from auth.users where id = player);
  assert not exists (select from jq.players where user_id = player);
  assert not exists (select from jq.sessions where user_id = player);
  assert exists (select from auth.users where id = invite);
  assert exists (select from jq.players where user_id = invite and archived);
  assert public.jq_player('admin-delete', target || jsonb_build_object('confirm', email))
    = '{"missing":true}'::jsonb;
  assert public.jq_player('admin-restore', target) = '{"missing":true}'::jsonb;
  assert public.jq_player('admin-archive', target) = '{"missing":true}'::jsonb;
end;
$test$;

rollback;
