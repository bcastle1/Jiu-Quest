-- Run after the username default migration in an empty, isolated database.
begin;
set local plpgsql.check_asserts = on;

do $test$
declare
  owner_id uuid := gen_random_uuid();
  suffix constant text := '@players.jiuquest.invalid';
  private_alias text := 'mat.hero' || suffix;
  player_session jsonb := jsonb_build_object('hash', repeat(md5(owner_id::text), 2));
  profile jsonb := player_session || '{"previous":"Mat Hero","visibility":"username"}'::jsonb;
  target jsonb := jsonb_build_object('id', owner_id);
  candidate text;
  result jsonb;
begin
  assert not exists (select from auth.users), 'Use an empty test database';
  insert into auth.users(id, email, email_confirmed_at, created_at, raw_app_meta_data)
    values (owner_id, private_alias, now(), now(), '{}'),
           (gen_random_uuid(), 'a.b' || suffix, now(), now(), '{"username":"A B","must_change_password":true}'),
           (gen_random_uuid(), 'later.user' || suffix, now(), now(), '{}');
  assert (select username from jq.players where user_id = owner_id) = 'mat hero';
  update auth.users set raw_app_meta_data = '{"username":"Mat Hero"}' where id = owner_id;
  -- Admin provisioning can supply metadata on insert or immediately afterward.
  update auth.users set raw_app_meta_data = '{"username":"Later User","must_change_password":true}'
    where email = 'later.user' || suffix;
  assert (select count(*) from jq.players where username in ('A B', 'Later User') and visibility = 'username') = 2;
  result := public.jq_account('login', player_session || target ||
    jsonb_build_object('valid', true, 'email', private_alias));
  assert result#>>'{user,username}' = 'Mat Hero' and result#>>'{user,visibility}' = 'username';
  -- No registration or later profile edit may reintroduce a pending choice.
  begin
    update jq.players set visibility = 'review' where user_id = owner_id;
    raise exception 'Accepted retired review setting';
  exception when check_violation then null;
  end;
  assert public.jq_account('lookup', '{"username":"MAT hero"}')->>'email' = private_alias;
  assert public.jq_account('lookup', '{"username":"mat.hero"}')->'email' = 'null'::jsonb;

  -- A space is distinct from every previously permitted separator.
  foreach candidate in array array['mat_hero', 'mat-hero', 'mathero'] loop
    insert into auth.users(id, email, email_confirmed_at, created_at, raw_app_meta_data)
      values (gen_random_uuid(), candidate || suffix, now(), now(), '{}');
    assert public.jq_account('lookup', jsonb_build_object('username', candidate))->>'email' = candidate || suffix;
  end loop;
  assert public.jq_account('profile', profile || '{"username":"a b"}'::jsonb) = '{"taken":true}'::jsonb;

  -- A direct write must respect the same storage rules as a profile update.
  foreach candidate in array array['Mat  Hero', ' Mat Hero', 'Mat Hero ', E'Mat\tHero', 'Mat.Hero'] loop
    begin
      update jq.players set username = candidate where user_id = owner_id;
      raise exception 'Accepted invalid username %', candidate;
    exception when check_violation then null;
    end;
  end loop;

  -- A player can opt out. Renaming, metadata updates and resuming a session
  -- must preserve the choice while the private Auth address stays fixed.
  profile := profile || '{"visibility":"hidden"}'::jsonb;
  assert public.jq_account('profile', profile || '{"username":"Mat Hero"}'::jsonb)#>>'{user,visibility}' = 'hidden';
  result := public.jq_account('profile', profile || '{"username":"The Mat Hero"}'::jsonb);
  assert result#>>'{user,username}' = 'The Mat Hero' and result#>>'{user,visibility}' = 'hidden';
  update auth.users set raw_app_meta_data = raw_app_meta_data || '{"must_change_password":false}'::jsonb
    where id = owner_id;
  result := public.jq_account('session', player_session);
  assert result#>>'{user,username}' = 'The Mat Hero' and result#>>'{user,visibility}' = 'hidden';
  assert public.jq_account('lookup', '{"username":"the mat hero"}')->>'email' = private_alias;
  assert public.jq_account('lookup', '{"username":"mat hero"}')->'email' = 'null'::jsonb;
  result := public.jq_account('admin-list', '{"page":1,"search":"THE mat hero"}');
  assert result->>'total' = '1' and result#>>'{players,0,id}' = owner_id::text;
  assert result#>>'{players,0,email}' = 'the mat hero' || suffix;
  assert public.jq_account('admin-archive', target) = '{"ok":true}'::jsonb;
  foreach candidate in array array['mat.hero', 'mat hero', 'the.mat.hero', 'themathero'] loop
    assert public.jq_account('admin-delete', target || jsonb_build_object('confirm', candidate || suffix))
      = '{"denied":true}'::jsonb;
  end loop;
  assert public.jq_account('admin-delete', target || jsonb_build_object('confirm', 'the mat hero' || suffix))
    = '{"ok":true}'::jsonb;
  assert not exists (select from auth.users where id = owner_id);
  assert (select count(*) from auth.users) = 5;
end;
$test$;

rollback;
