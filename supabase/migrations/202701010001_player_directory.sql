-- Sort the private directory before pagination. Keep jq_account's exact-email
-- priority for internal lookups during account provisioning and recovery.
begin;
create or replace function public.jq_player_directory(payload jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
  with directory as (
    select u.id,
      case when u.email like '%@players.jiuquest.invalid'
        then lower(p.username) || '@players.jiuquest.invalid' else u.email end as email,
      case when u.email not like '%@players.jiuquest.invalid' then p.username end as handle,
      u.created_at as "createdAt", coalesce(p.failed_attempts, 0) as "failedAttempts",
      coalesce(p.locked, false) as locked, coalesce(p.archived, false) as archived,
      u.email_confirmed_at is not null as confirmed,
      lower(coalesce(p.username, u.email)) collate "C" as sort_name
    from auth.users u left join jq.players p on p.user_id = u.id
    where u.deleted_at is null and u.email is not null
  ), matching as (
    select d.* from directory d
    cross join (select lower(btrim(coalesce(payload->>'search', ''))) as term) q
    where strpos(lower(d.email), term) > 0 or strpos(d.sort_name, term) > 0
  ), page as (
    select * from matching order by sort_name, id
    limit 25 offset (greatest(1, (payload->>'page')::integer) - 1)::bigint * 25
  )
  select jsonb_build_object(
    'players', coalesce((select jsonb_agg(to_jsonb(p) - 'sort_name' order by sort_name, id) from page p), '[]'::jsonb),
    'total', (select count(*) from matching), 'limit', (select attempt_limit from jq.settings));
$$;
revoke all on function public.jq_player_directory(jsonb) from public, anon, authenticated;
grant execute on function public.jq_player_directory(jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
