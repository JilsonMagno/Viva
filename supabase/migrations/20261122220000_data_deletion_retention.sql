-- Exclusão atômica dos dados do próprio usuário.
create or replace function public.viva_delete_my_data()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  delete from public.viva_reports where user_id = uid;
  delete from public.viva_data where user_id = uid;
end;
$$;

alter function public.viva_delete_my_data() owner to service_role;
revoke all on function public.viva_delete_my_data() from public;
revoke all on function public.viva_delete_my_data() from anon;
grant execute on function public.viva_delete_my_data() to authenticated;
grant select, delete on table public.viva_data to service_role;
grant select, delete on table public.viva_reports to service_role;

-- Retenção de relatórios: 90 dias por padrão, executada pelo service_role.
create index if not exists viva_reports_created_at_idx on public.viva_reports (created_at);

create or replace function public.viva_prune_reports(max_age interval default interval '90 days')
returns integer
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  removed integer;
begin
  if max_age < interval '1 day' then
    raise exception 'max_age must be at least 1 day' using errcode = '22023';
  end if;
  delete from public.viva_reports where created_at < now() - max_age;
  get diagnostics removed = row_count;
  return removed;
end;
$$;

revoke all on function public.viva_prune_reports(interval) from public;
revoke all on function public.viva_prune_reports(interval) from anon, authenticated;
grant execute on function public.viva_prune_reports(interval) to service_role;
