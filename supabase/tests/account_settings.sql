-- Run after the account settings migration in an isolated test database.
begin;
set local plpgsql.check_asserts = on;

do $test$
declare
  owner_id uuid := gen_random_uuid();
  other_id uuid := gen_random_uuid();
  original text := owner_id::text || '@test.invalid';
  destination text := 'new-' || original;
  other_address text := 'other@players.jiuquest.invalid';
  signup timestamptz := '2026-01-02T03:04:05+00';
  first_session jsonb := jsonb_build_object('hash', repeat(md5(owner_id::text), 2));
  second_session jsonb := jsonb_build_object('hash', repeat(md5(gen_random_uuid()::text), 2));
  other_session jsonb := jsonb_build_object('hash', repeat(md5(other_id::text), 2));
  login jsonb := jsonb_build_object('id', owner_id, 'email', original, 'valid', true);
  accepted jsonb := jsonb_build_object('codeHash', repeat('a', 64));
  rejected jsonb := jsonb_build_object('codeHash', repeat('b', 64));
  request jsonb := first_session || accepted || jsonb_build_object('id', owner_id, 'email', destination);
  publish jsonb := first_session || jsonb_build_object('visibility', 'email', 'username', '', 'previous', '',
                                                      'previousEmail', original, 'confirmEmail', true);
  removal jsonb := first_session || jsonb_build_object('id', owner_id, 'confirm', 'DELETE');
  denied jsonb := '{"denied":true}';
  invalid jsonb := '{"invalid":true}';
  sent jsonb := '{"send":true}';
  unsent jsonb := '{"send":false}';
  result jsonb;
begin
  assert has_function_privilege('service_role', 'public.jq_account(text,jsonb)', 'execute');
  assert not has_function_privilege('anon', 'public.jq_account(text,jsonb)', 'execute');
  assert not has_function_privilege('authenticated', 'public.jq_account(text,jsonb)', 'execute');
  assert not has_table_privilege('service_role', 'jq.email_changes', 'select');
  insert into auth.users(id, email, email_confirmed_at, created_at)
    values (owner_id, original, now(), signup), (other_id, other_address, now(), now());
  result := public.jq_account('login', login || first_session);
  assert (result#>>'{user,createdAt}')::timestamptz = signup;
  result := public.jq_account('session', first_session);
  assert (result#>>'{user,createdAt}')::timestamptz = signup;
  result := public.jq_account('profile', publish);
  assert (result#>>'{user,createdAt}')::timestamptz = signup and result#>>'{user,visibility}' = 'email';
  perform public.jq_account('login', login || second_session);
  perform public.jq_account('login', other_session ||
    jsonb_build_object('id', other_id, 'email', other_address, 'valid', true));
  assert public.jq_account('save', first_session ||
    '{"version":0,"progress":{"fighters":[]},"stats":{"match":1}}'::jsonb) = '{"version":1}'::jsonb;

  -- No session or password verification for a different identity can authorize a change.
  assert public.jq_account('email-start', request - 'hash') = denied;
  assert public.jq_account('email-start', request || other_session) = denied;
  assert public.jq_account('delete-account', removal || other_session) = denied;
  assert public.jq_account('delete-account', removal - 'confirm') = denied;
  assert public.jq_account('delete-account', removal || '{"confirm":"delete"}'::jsonb) = denied;
  update auth.users set raw_app_meta_data = '{"must_change_password":true}' where id = owner_id;
  assert public.jq_account('email-start', request) = denied;
  assert public.jq_account('delete-account', removal) = denied;
  update auth.users set raw_app_meta_data = '{}', email_confirmed_at = null where id = owner_id;
  assert public.jq_account('email-confirm', first_session || accepted) = denied;
  assert public.jq_account('delete-account', removal) = denied;
  update auth.users set email_confirmed_at = now() where id = owner_id;
  update jq.players set locked = true where user_id = owner_id;
  assert public.jq_account('email-start', request) = denied;
  assert public.jq_account('delete-account', removal) = denied;
  update jq.players set locked = false where user_id = owner_id;

  -- A new issue replaces the old code. Occupied destinations cancel any outstanding code.
  assert public.jq_account('email-start', request || '{"codeHash":"bad"}'::jsonb) = unsent;
  assert public.jq_account('email-start', request || jsonb_build_object('email', other_address)) = unsent;
  assert public.jq_account('email-start', request) = sent;
  assert exists (select from jq.email_changes where user_id = owner_id and code_hash = accepted->>'codeHash'
    and expires_at between now() + interval '10 minutes' and clock_timestamp() + interval '10 minutes');
  assert public.jq_account('email-start', request || jsonb_build_object('email', upper(original))) = unsent;
  assert public.jq_account('email-confirm', first_session || accepted) = invalid;
  assert public.jq_account('email-start', request) = sent;
  assert public.jq_account('email-start', request || second_session || rejected) = sent;
  assert public.jq_account('email-confirm', first_session || rejected) = invalid;
  assert exists (select from jq.email_changes where user_id = owner_id and failed_attempts = 0);
  assert public.jq_account('email-confirm', second_session || accepted) = invalid;
  update jq.email_changes set expires_at = now() - interval '1 minute' where user_id = owner_id;
  assert public.jq_account('email-confirm', second_session || rejected) = invalid;
  assert not exists (select from jq.email_changes where user_id = owner_id);
  assert public.jq_account('email-start', request) = sent;
  for n in 1..5 loop
    assert public.jq_account('email-confirm', first_session || rejected) = invalid;
  end loop;
  assert public.jq_account('email-confirm', first_session || accepted) = invalid;
  assert not exists (select from jq.email_changes where user_id = owner_id);

  -- On the fifth try a correct code is still valid. It cannot be replayed.
  assert public.jq_account('email-start', request) = sent;
  for n in 1..4 loop
    assert public.jq_account('email-confirm', first_session || rejected) = invalid;
  end loop;
  assert public.jq_account('email-confirm', first_session || accepted)
    = jsonb_build_object('id', owner_id, 'email', destination);
  assert public.jq_account('email-confirm', first_session || accepted) = invalid;
  assert public.jq_account('email-start', request) = unsent;
  assert public.jq_account('profile', publish) = '{"conflict":true}'::jsonb;
  assert public.jq_account('session', second_session) = denied;
  assert public.jq_account('session', first_session)#>>'{user,visibility}' = 'hidden';

  -- Simulate a racing sign-in and the Auth admin's verified email update.
  perform public.jq_account('login', login || second_session);
  update auth.users set email = destination where id = owner_id;
  assert public.jq_account('session', second_session) = denied;
  result := public.jq_account('session', first_session);
  assert result#>>'{user,email}' = destination and result#>>'{user,visibility}' = 'hidden';
  assert result->>'version' = '1' and (result#>>'{user,createdAt}')::timestamptz = signup;
  assert not exists (select from jq.email_changes where user_id = owner_id);
  assert public.jq_account('profile', publish) = '{"conflict":true}'::jsonb;
  publish := publish || jsonb_build_object('previousEmail', destination);
  assert public.jq_account('profile', publish - 'confirmEmail') = '{"conflict":true}'::jsonb;
  assert public.jq_account('profile', publish)#>>'{user,visibility}' = 'email';

  -- A username stays visible when that player adds a real recovery email.
  assert public.jq_account('email-start', other_session || accepted ||
    jsonb_build_object('id', other_id, 'email', original)) = sent;
  assert public.jq_account('email-confirm', other_session || accepted)->>'id' = other_id::text;
  update auth.users set email = original where id = other_id;
  assert public.jq_account('session', other_session)#>>'{user,visibility}' = 'username';
  assert public.jq_account('lookup', '{"username":"Other"}')->>'email' = original;

  -- Deletion cascades to the authenticated owner only, including pending codes.
  assert public.jq_account('email-start', request || jsonb_build_object('email', 'next-' || original)) = sent;
  assert public.jq_account('delete-account', removal) = '{"deleted":true}'::jsonb;
  assert public.jq_account('delete-account', removal) = denied;
  assert not exists (select from auth.users where id = owner_id);
  assert not exists (select from jq.players where user_id = owner_id);
  assert not exists (select from jq.sessions where user_id = owner_id);
  assert not exists (select from jq.email_changes where user_id = owner_id);
  assert public.jq_account('session', other_session)#>>'{user,id}' = other_id::text;
end;
$test$;

rollback;
