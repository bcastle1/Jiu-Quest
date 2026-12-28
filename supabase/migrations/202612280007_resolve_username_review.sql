begin;
-- A player who already saved a preference is no longer in review.
-- Keep that choice even if the player changes it during this release.
update jq.players set visibility = 'username' where visibility = 'review';

alter table jq.players
  drop constraint players_visibility_choice_check,
  add constraint players_visibility_choice_check
    check (visibility in ('username', 'hidden', 'email'));
commit;
