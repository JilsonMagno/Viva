-- Relatórios de problemas: estrutura mínima, RLS, limites e retenção.
-- A tabela de relatórios pode não existir; ela é criada abaixo. A tabela
-- viva_data é uma dependência explícita da migration inicial.

do $$
begin
  if to_regclass('public.viva_data') is null then
    raise exception 'viva_data missing: apply 20261122090000_init.sql first'
      using errcode = '42P01';
  end if;
end;
$$;

create table if not exists public.viva_reports (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  app_version text not null default '',
  kind text not null default 'chat',
  message text not null default '',
  context jsonb not null default '{}'::jsonb,
  status text not null default 'open',
  constraint viva_reports_version_size check (char_length(app_version) <= 40),
  constraint viva_reports_kind_size check (char_length(kind) between 1 and 40),
  constraint viva_reports_message_size check (char_length(message) <= 8000),
  constraint viva_reports_context_object check (jsonb_typeof(context) = 'object'),
  constraint viva_reports_context_size check (pg_column_size(context) <= 32768),
  constraint viva_reports_kind_allowlist check (kind in ('chat', 'photo', 'meal', 'other')),
  constraint viva_reports_status_size check (char_length(status) <= 40)
);

comment on table public.viva_reports is 'Relatórios de problemas enviados pelo botão Reportar. Leitura apenas por service role.';

alter table public.viva_reports enable row level security;
alter table public.viva_reports force row level security;

revoke all on table public.viva_reports from anon;
revoke all on table public.viva_reports from authenticated;
grant insert on table public.viva_reports to authenticated;

-- O service_role só precisa ler e apagar para suporte e retenção.
revoke all on table public.viva_reports from service_role;
grant select, delete on table public.viva_reports to service_role;

drop policy if exists viva_reports_insert_own on public.viva_reports;
create policy viva_reports_insert_own on public.viva_reports
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

-- Tabelas criadas por versões antigas podem não ter as constraints novas.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.viva_reports'::regclass
      and conname = 'viva_reports_context_size'
  ) then
    alter table public.viva_reports
      add constraint viva_reports_context_size
      check (pg_column_size(context) <= 32768) not valid;
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.viva_reports'::regclass
      and conname = 'viva_reports_kind_allowlist'
  ) then
    alter table public.viva_reports
      add constraint viva_reports_kind_allowlist
      check (kind in ('chat', 'photo', 'meal', 'other')) not valid;
  end if;
end;
$$;

create index if not exists viva_reports_created_at_idx on public.viva_reports (created_at);

-- Exclusão atômica do diário e dos relatórios do próprio usuário.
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
revoke all on table public.viva_data from service_role;
grant select, delete on table public.viva_data to service_role;

-- Retenção de relatórios: 90 dias por padrão, executada pelo service_role.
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
