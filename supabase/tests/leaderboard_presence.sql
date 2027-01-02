-- Run in an empty, isolated database after the leaderboard presence migration.
begin;
set local plpgsql.check_asserts = on;

do $test$
declare
  champion uuid := gen_random_uuid();
  rival uuid := gen_random_uuid();
  tab jsonb := jsonb_build_object('tab',gen_random_uuid(),'hash',repeat('a',64));
  other_device jsonb := jsonb_build_object('tab',gen_random_uuid(),'hash',repeat('b',64));
  weights jsonb := '{"rep":1,"maxFightersPerAccount":2}';
  offline jsonb;
  online jsonb;
  result jsonb;
  entry jsonb;
begin
  assert not exists (select from auth.users), 'Use an empty test database';
  insert into auth.users(id, email, created_at, email_confirmed_at)
    values (champion, 'champion@test.invalid', now(), now()), (rival, 'rival@test.invalid', now(), now());
  -- Same public label and roster ID on two accounts. The champion's fighters
  -- take first and third, with a third fighter outside the per-account limit.
  insert into jq.players(user_id, username, visibility, progress, score_stats)
    values (champion, 'HiddenChampion', 'hidden', '{"selectedFighterId":"selected"}',
      '{"fighters":[{"fighterId":"shared-id","character":"Ace","rep":101},
                    {"fighterId":"selected","character":"Shadow","rep":99},
                    {"fighterId":"bench","character":"Bench","rep":98}]}'),
      (rival, 'Rival', 'username', '{"selectedFighterId":"shared-id"}',
      '{"fighters":[{"fighterId":"shared-id","character":"Ace","rep":100}]}');
  insert into jq.sessions(token_hash, user_id)
    values (tab->>'hash', champion), (other_device->>'hash', champion), (repeat('c',64), rival);

  -- Neither logging in nor an anonymous visitor puts a signed-in fighter online.
  perform public.jq_presence('join',jsonb_build_object('tab',gen_random_uuid()));
  offline := jq.standings(weights, tab->>'hash');
  assert jsonb_array_length(offline->'leaders') = 3 and jsonb_array_length(offline->'roster') = 3;
  for entry in select value from jsonb_array_elements(
      (offline->'leaders') || (offline->'roster') || jsonb_build_array(offline->'self')) loop
    assert entry->'online' = 'false'::jsonb;
  end loop;

  perform public.jq_presence('join', tab);
  perform public.jq_presence('join', other_device);
  online := jq.standings(weights, tab->>'hash');
  result := jq.standings(weights, null);
  assert result = jsonb_build_object('self',null,'roster','[]'::jsonb,'leaders',online->'leaders');
  assert result = public.jq_account('leaderboard', jsonb_build_object('weights',weights));
  assert position('HiddenChampion' in result::text) = 0 and position(champion::text in result::text) = 0;
  assert position('shared-id' in result::text) = 0 and position('@' in result::text) = 0;
  assert jsonb_array_length(result->'leaders') = 3;
  for i in 0..2 loop
    -- The live flag is the only difference, even with two sessions.
    assert result->'leaders'->i = (offline->'leaders'->i) || jsonb_build_object('online', i <> 1);
    assert online->'roster'->i = (offline->'roster'->i) || '{"online":true}'::jsonb;
    assert online->'roster'->i->'active' = to_jsonb(i = 1);
  end loop;
  assert online->'self' = online#>'{leaders,2}' and online#>'{self,online}' = 'true'::jsonb;
  assert online#>'{roster,2,place}' = 'null'::jsonb;
  assert jq.standings(weights, repeat('c',64))#>'{self,online}' = 'false'::jsonb;

  -- The remaining device keeps both dots until its session is revoked.
  update jq.presence set expires_at = statement_timestamp() - interval '1 second'
    where token_hash = tab->>'hash';
  assert jq.standings(weights, tab->>'hash') = online;
  delete from jq.sessions where token_hash = other_device->>'hash';
  assert jq.standings(weights, tab->>'hash') = offline;
  perform public.jq_presence('join', tab);
  assert jq.standings(weights, tab->>'hash') = online;
  update jq.players set locked = true where user_id = champion;
  assert jq.standings(weights, null)->'leaders' = offline->'leaders';
  update jq.players set locked = false where user_id = champion;
  perform public.jq_presence('leave', tab);
  assert jq.standings(weights, tab->>'hash') = offline;

  -- Fill places 4 through 101 with distinct scores. Verify each visibility
  -- boundary and the online state on both sides of the public cutoff.
  insert into auth.users(id, email, created_at, email_confirmed_at)
    select gen_random_uuid(), 'rank' || n || '@test.invalid', now(), now() from generate_series(4,101) n;
  insert into jq.players(user_id, username, visibility, progress, score_stats)
    select u.id, 'Rank ' || n, case when n in (10,11) then 'email' else 'username' end,
      '{"selectedFighterId":"shared-id"}'::jsonb, jsonb_build_object('fighters',jsonb_build_array(
        jsonb_build_object('fighterId','shared-id','character','Fighter ' || n,'rep',102 - n)))
      from generate_series(4,101) n join auth.users u on u.email = 'rank' || n || '@test.invalid';
  insert into jq.sessions(token_hash, user_id)
    select lpad(n::text,64,'0'), p.user_id from unnest(array[26,100,101]) n
      join jq.players p on p.username = 'Rank ' || n;
  perform public.jq_presence('join',jsonb_build_object('tab',gen_random_uuid(),'hash',lpad(n::text,64,'0')))
    from unnest(array[26,100,101]) n;
  result := jq.standings(weights, null);
  assert jsonb_array_length(result->'leaders') = 100;
  for n in 1..100 loop
    entry := result->'leaders'->(n - 1);
    assert entry->'place' = to_jsonb(n) and entry->'score' = to_jsonb(102 - n);
    assert entry->'online' = to_jsonb(n in (26,100));
    assert entry - array['place','character','name','score','portrait','profile','belt',
      'stripes','matches','wins','counts','online'] = '{}'::jsonb;
    if n > 25 then assert entry->'name' = 'null'::jsonb; end if;
  end loop;
  assert result#>>'{leaders,9,name}' = 'rank10@test.invalid' and result#>'{leaders,10,name}' = 'null'::jsonb;
  assert result#>>'{leaders,24,name}' = 'Rank 25' and result#>>'{leaders,99,character}' = 'Fighter 100';
  assert position('Fighter 101' in result::text) = 0;
  online := jq.standings(weights, lpad('101',64,'0'));
  assert online->'leaders' = result->'leaders';
  assert online#>'{self,place}' = '101'::jsonb and online#>'{self,online}' = 'true'::jsonb;
  assert online#>'{roster,0,online}' = 'true'::jsonb and online#>'{self,name}' = 'null'::jsonb;
end;
$test$;
rollback;
