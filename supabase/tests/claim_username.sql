-- Run in an isolated database after the account and username migrations.
begin;
set local plpgsql.check_asserts = on;
do $test$
declare
  owner_id uuid := gen_random_uuid();
  address text := owner_id::text || '@example.invalid';
  login jsonb := jsonb_build_object('id', owner_id, 'email', address, 'valid', true,
    'hash', repeat(md5(owner_id::text), 2));
  claim jsonb;
  result jsonb;
begin
  assert not exists (select from auth.users), 'Use an empty test database';
  assert not has_function_privilege('anon', 'public.jq_claim_username(jsonb)', 'execute');
  assert not has_function_privilege('authenticated', 'public.jq_claim_username(jsonb)', 'execute');
  assert has_function_privilege('service_role', 'public.jq_claim_username(jsonb)', 'execute');
  insert into auth.users(id, email, email_confirmed_at, created_at, raw_app_meta_data)
    values (owner_id, address, now(), now(), '{}'),
      (gen_random_uuid(), 'taken@players.jiuquest.invalid', now(), now(), '{}');
  perform public.jq_account('login', login);
  update jq.players set visibility = 'hidden', version = 7,
    progress = '{"fighters":[{"id":"a","name":"Old","wins":19}],"selectedFighterId":"a"}'
    where user_id = owner_id;
  claim := login || '{"version":7,"username":"New Name","visibility":"hidden",
    "progress":{"fighters":[{"id":"a","name":"Old","privateName":"New Name","publicAlias":"Old","wins":19}],"selectedFighterId":"a"},
    "stats":{"fighters":[{"fighterId":"a","character":"Old"}]}}'::jsonb;
  assert public.jq_claim_username(claim - 'hash') = '{"denied":true}'::jsonb;
  assert public.jq_claim_username(claim || '{"version":6}'::jsonb) = '{"conflict":true}'::jsonb;
  assert public.jq_claim_username(claim || '{"visibility":"username"}'::jsonb) = '{"conflict":true}'::jsonb;
  assert public.jq_claim_username(claim || '{"username":"Taken"}'::jsonb) = '{"taken":true}'::jsonb;
  -- A rejected save after the profile write rolls back the name as well.
  assert public.jq_claim_username(claim || '{"progress":null}'::jsonb) = '{"conflict":true}'::jsonb;
  assert (select username is null and version = 7 from jq.players where user_id = owner_id);
  result := public.jq_claim_username(claim);
  assert result#>>'{user,username}' = 'New Name' and result#>>'{user,visibility}' = 'hidden';
  assert result->>'version' = '8';
  assert (select progress = claim->'progress' and score_stats = claim->'stats' from jq.players where user_id = owner_id);
  assert public.jq_claim_username(claim || '{"version":8,"username":"Other Name"}'::jsonb) = '{"conflict":true}'::jsonb;
end;
$test$;
rollback;
