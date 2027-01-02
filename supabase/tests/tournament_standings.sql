-- Run in an empty, isolated database after the Tournament standings migration.
begin;
set local plpgsql.check_asserts = on;

do $test$
declare
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  weights jsonb := '{"match":20,"win":5,"traditional":5,"legendary":10,"lossLegendary":4,"rep":1,
                     "rivalDifficulty":0,"lossRival":0,"maxFightersPerAccount":3}';
  own_hash text := repeat('a', 64);
  board jsonb;
  entry jsonb;
begin
  assert not exists (select from auth.users), 'Use an empty test database';
  assert not has_function_privilege('service_role', 'jq.standings(jsonb,text)', 'execute');
  insert into auth.users(id, email, created_at, email_confirmed_at) values
    (a, 'a@test.invalid', now(), now()), (b, 'b@test.invalid', now() - interval '1 day', now());
  insert into jq.players(user_id, username, visibility, progress, score_stats) values
    (a, 'Private', 'hidden', '{"selectedFighterId":"shared-id"}',
      '{"fighters":[{"fighterId":"shared-id","character":"Ace","match":2,"win":1,"traditional":1},
                    {"fighterId":"second","character":"Bear","rep":155},
                    {"fighterId":"third","character":"Cat"}]}'),
    (b, 'Other', 'username', '{"selectedFighterId":"shared-id"}',
      '{"fighters":[{"fighterId":"shared-id","character":"Drake","rep":156,"tournament":99,"tournamentPenalty":99},
                    {"fighterId":"second","character":"Eagle","rep":116}]}');
  insert into jq.sessions(token_hash, user_id) values (own_hash, a);
  board := jq.standings(weights, own_hash);
  assert board#>>'{self,score}' = '50' and jsonb_array_length(board->'leaders') = 4;

  -- The same roster IDs on separate accounts must never share points.
  insert into jq.tournament_records(user_id, fighter_id, wins, losses) values
    (a, 'shared-id', 2, 1), (a, 'third', 0, 6), (b, 'second', 1, 0), (b, 'removed', 40, 0);
  board := public.jq_account('leaderboard', jsonb_build_object('weights',weights,'hash',own_hash));
  assert board = jq.standings(weights, own_hash);
  -- Four scores of 156. Combined wins decide the first two places, then
  -- the fighter with six losses places above a fighter with no matches.
  assert (select array_agg(e->>'character' order by ord)
    from jsonb_array_elements(board->'leaders') with ordinality l(e,ord)) = array['Ace','Eagle','Cat','Drake','Bear'];
  entry := board->'self';
  assert entry = board#>'{leaders,0}';
  assert entry @> '{"score":156,"wins":3,"matches":5,"name":null,
    "counts":{"match":5,"win":3,"traditional":1,"legendary":0,"tournament":2,"lossTournament":1}}'::jsonb;
  assert board#>>'{leaders,1,counts,tournament}' = '1' and not (board#>'{leaders,1,counts}' ? 'lossTournament');
  assert board#>>'{leaders,2,counts,lossTournament}' = '6' and not (board#>'{leaders,2,counts}' ? 'tournament');
  assert board#>>'{leaders,3,score}' = '156' and board#>>'{leaders,3,matches}' = '0';
  assert not (board#>'{leaders,3,counts}' ?| array['tournament','lossTournament']);
  assert board#>>'{leaders,4,score}' = '155';
  assert position('Private' in (board->'leaders')::text) = 0 and position('shared-id' in (board->'leaders')::text) = 0;

  board := jq.standings(weights || '{"maxFightersPerAccount":1}', own_hash);
  assert jsonb_array_length(board->'leaders') = 2 and jsonb_array_length(board->'roster') = 3;
  assert board#>>'{leaders,1,character}' = 'Eagle';
  assert board#>'{roster,1,place}' = 'null'::jsonb and board#>>'{roster,1,score}' = '156';

  -- Published defaults pay 118 per Tournament win and 33 per loss.
  board := jq.standings(weights || '{"rivalDifficulty":1,"lossRival":1}', own_hash);
  assert board#>'{self}' @> '{"score":319,"matches":5,"wins":3,"counts":{"rivalDifficulty":0,"lossRival":0}}'::jsonb;
  assert board#>'{leaders,1}' @> '{"character":"Eagle","score":234}'::jsonb;
  assert board#>'{leaders,2}' @> '{"character":"Cat","score":198}'::jsonb;

  -- Publishing new weights reprices the confirmed wins and losses without
  -- updating either fighter's save, or awarding these points twice.
  weights := weights || '{"match":10,"win":3,"traditional":4,"legendary":20,"lossLegendary":9}';
  board := jq.standings(weights, own_hash);
  assert board#>'{self}' @> '{"place":5,"score":124,"wins":3,"matches":5}'::jsonb;
  assert board#>'{leaders,2}' @> '{"character":"Eagle","score":154}'::jsonb;
  assert board#>'{leaders,3}' @> '{"character":"Cat","score":126}'::jsonb;
  assert (select score_stats#>>'{fighters,0,match}' from jq.players where user_id = a) = '2';

  -- A penalty offsets the complete loss amount, including its match points.
  -- No score, roster ID or account other than this fighter is charged.
  assert not (board#>'{self,counts}' ? 'tournamentPenalty');
  update jq.tournament_records set penalties = 1 where user_id = a and fighter_id = 'shared-id';
  weights := weights || '{"match":20,"win":5,"traditional":5,"legendary":10,"lossLegendary":4,
                          "rivalDifficulty":1,"lossRival":1,"tournamentPenalty":10000}';
  board := jq.standings(weights, own_hash);
  assert board#>'{self}' @> '{"score":286,"matches":6,"wins":3,
    "counts":{"match":5,"win":3,"tournament":2,"lossTournament":1,"tournamentPenalty":1}}'::jsonb;
  assert (board#>>'{self,matches}')::int - (board#>>'{self,wins}')::int = 3;
  assert board#>'{leaders,0}' = board->'self';
  assert board#>'{roster,0}' @> (board->'self');
  assert board#>'{leaders,2}' @> '{"character":"Cat","score":198}'::jsonb;
  assert board#>'{leaders,3}' @> '{"character":"Drake","score":156}'::jsonb;
  assert not (board#>'{leaders,3,counts}' ? 'tournamentPenalty');

  -- A fighter with no completed matches can have a negative score. Only the
  -- owner sees that score until it becomes positive enough to rank.
  insert into jq.tournament_records (user_id, fighter_id, penalties) values (a, 'second', 5);
  update jq.players set progress = '{"selectedFighterId":"second"}' where user_id = a;
  board := jq.standings(weights, own_hash);
  assert board#>'{self}' @> '{"place":null,"score":-10,"wins":0,"matches":5,
    "counts":{"match":0,"win":0,"tournamentPenalty":5}}'::jsonb;
  assert board#>'{roster,2}' @> (board->'self') and jsonb_array_length(board->'leaders') = 4;
  assert not (board#>'{self,counts}' ?| array['tournament','lossTournament']);
  board := jq.standings(weights || '{"match":10}', own_hash);
  assert board#>'{self}' @> '{"place":5,"score":40,"wins":0,"matches":5,"counts":{"match":0,"tournamentPenalty":5}}'::jsonb;
  assert board#>'{leaders,4}' = board->'self';
  assert board#>'{roster,2}' @> (board->'self');

  -- A forfeit can be the first and only entry in a fighter's history.
  -- The exact negative loss amount applies once, even after re-pricing.
  update jq.players set score_stats = jsonb_set(score_stats,'{fighters,1,rep}','0') where user_id = a;
  update jq.tournament_records set penalties = 1 where user_id = a and fighter_id = 'second';
  board := jq.standings(weights, own_hash);
  assert board->'self' @> '{"score":-33,"place":null,"wins":0,"matches":1,
    "counts":{"win":0,"match":0,"tournamentPenalty":1}}';
  assert board#>'{roster,2}' @> (board->'self');
  assert not (board#>'{self,counts}' ?| array['tournament','lossTournament']);
  board := jq.standings(weights || '{"match":10}', own_hash);
  assert board->'self' @> '{"score":-23,"wins":0,"matches":1,"counts":{"match":0,"tournamentPenalty":1}}';
  assert (select wins = 0 and losses = 0 and penalties = 1 from jq.tournament_records where user_id = a and fighter_id = 'second');

  -- Neither tied fighter has completed a match. A penalty may add a record
  -- loss, but the older account still wins this tie by creation date.
  update jq.players set score_stats = jsonb_set(score_stats,'{fighters,1,rep}','189') where user_id = a;
  board := jq.standings(weights, own_hash);
  assert board#>'{leaders,3}' @> '{"character":"Drake","score":156,"matches":0}';
  assert board#>'{leaders,4}' @> '{"character":"Bear","score":156,"matches":1,"wins":0,"counts":{"match":0}}';
end;
$test$;
rollback;
